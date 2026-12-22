//! End-to-end tests of the HTTP API against an in-memory database and a temp blob directory.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use ql_server::app::{self, AppState};
use ql_server::blobstore::BlobStore;
use ql_server::config::Config;
use ql_server::repo::{Data, users};
use ql_server::session;
use serde_json::{Value, json};
use tower::ServiceExt;

struct Harness {
    router: Router,
    state: AppState,
    _dir: tempfile::TempDir,
}

struct Client<'a> {
    h: &'a Harness,
    cookie: Option<String>,
    vault: String,
}

struct Res {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}

impl Res {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|_| panic!("not json: {}", String::from_utf8_lossy(&self.body)))
    }
}

async fn harness() -> Harness {
    let _ = tracing_subscriber::fmt()
        .with_test_writer()
        .with_env_filter("ql_server=debug")
        .try_init();
    let dir = tempfile::tempdir().unwrap();
    let data = Data {
        db: ql_server::db::open_memory().await.unwrap(),
        blobs: BlobStore::open(dir.path()).await.unwrap(),
    };
    let config = Config {
        data_dir: dir.path().to_owned(),
        secure_cookies: false,
        max_upload_bytes: 1 << 20,
        ..Config::default()
    };
    let state = AppState::new(data, config).unwrap();
    Harness {
        router: app::router(state.clone()),
        state,
        _dir: dir,
    }
}

impl Harness {
    /// Pretends every blob was uploaded (or last used) `days` ago.
    async fn age_blobs(&self, days: u32) {
        self.exec(&format!(
            "UPDATE blob SET uploaded_at = time::now() - {days}d"
        ))
        .await;
    }

    async fn exec(&self, sql: &str) {
        let db = &self.state.data.db;
        db.query(sql).await.unwrap().check().unwrap();
    }

    async fn sweep(&self) -> ql_server::repo::blobs::SweepReport {
        let data = &self.state.data;
        ql_server::repo::ideas::purge_old_trash(data).await.unwrap();
        ql_server::repo::blobs::sweep(&data.db, &data.blobs)
            .await
            .unwrap()
    }

    async fn request(&self, req: Request<Body>) -> Res {
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let body = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        Res {
            status,
            headers,
            body,
        }
    }

    async fn user(&self, name: &str) -> Client<'_> {
        let hash = session::hash_password("correct horse").unwrap();
        users::create_with_vault(&self.state.data.db, name, &hash)
            .await
            .unwrap();
        let res = self
            .request(
                Request::post("/api/v1/auth/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({"username": name, "password": "correct horse"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await;
        assert_eq!(res.status, StatusCode::OK);
        let cookie = res
            .headers
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Strict"));
        let cookie = cookie.split(';').next().unwrap().to_owned();
        let vault = res.json()["vaults"][0]["id"].as_str().unwrap().to_owned();
        Client {
            h: self,
            cookie: Some(cookie),
            vault,
        }
    }
}

impl Client<'_> {
    fn url(&self, path: &str) -> String {
        format!("/api/v1/vaults/{}{}", self.vault, path)
    }

    async fn send(&self, method: Method, uri: &str, body: Option<Value>) -> Res {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(c) = &self.cookie {
            req = req.header(header::COOKIE, c);
        }
        let req = match body {
            Some(b) => req
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        };
        self.h.request(req.unwrap()).await
    }

    async fn get(&self, path: &str) -> Res {
        self.send(Method::GET, &self.url(path), None).await
    }
    async fn post(&self, path: &str, body: Value) -> Res {
        self.send(Method::POST, &self.url(path), Some(body)).await
    }
    async fn put(&self, path: &str, body: Value) -> Res {
        self.send(Method::PUT, &self.url(path), Some(body)).await
    }
    async fn delete(&self, path: &str) -> Res {
        self.send(Method::DELETE, &self.url(path), None).await
    }

    async fn save(&self, id: &str, rev: &Value, blocks: Value) -> Res {
        self.put(
            &format!("/ideas/{id}/content"),
            json!({"base_rev": rev, "blocks": blocks}),
        )
        .await
    }

    async fn upload(&self, mime: &str, bytes: Vec<u8>) -> Res {
        let mut req = Request::post(self.url("/blobs")).header(header::CONTENT_TYPE, mime);
        if let Some(c) = &self.cookie {
            req = req.header(header::COOKIE, c);
        }
        self.h.request(req.body(Body::from(bytes)).unwrap()).await
    }

    async fn idea(&self, body: Value) -> Value {
        let res = self.post("/ideas", body).await;
        assert_eq!(
            res.status,
            StatusCode::CREATED,
            "{}",
            String::from_utf8_lossy(&res.body)
        );
        res.json()
    }
}

fn png(extra: &[u8]) -> Vec<u8> {
    let mut v = vec![
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, b'I', b'H', b'D', b'R',
    ];
    v.extend_from_slice(extra);
    v
}

fn ids(idea: &Value) -> Vec<String> {
    idea["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn auth_flow() {
    let h = harness().await;
    let anon = Client {
        h: &h,
        cookie: None,
        vault: "01JF8ZQ3V7K2M4N6P8R0S2T4W6".into(),
    };
    let res = anon.send(Method::GET, "/api/v1/me", None).await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
    assert_eq!(res.json()["code"], "unauthenticated");

    let bad = h
        .request(
            Request::post("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"username": "nobody", "password": "x"}).to_string(),
                ))
                .unwrap(),
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNAUTHORIZED);
    assert_eq!(bad.json()["code"], "invalid_credentials");

    let alice = h.user("alice").await;
    let me = alice.send(Method::GET, "/api/v1/me", None).await.json();
    assert_eq!(me["user"]["username"], "alice");
    assert_eq!(me["vaults"][0]["role"], "owner");

    let res = alice.send(Method::POST, "/api/v1/auth/logout", None).await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    let res = alice.send(Method::GET, "/api/v1/me", None).await;
    assert_eq!(res.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn idea_lifecycle() {
    let h = harness().await;
    let c = h.user("alice").await;

    let idea = c
        .idea(json!({
            "tags": ["Melody", "minor", "melody"],
            "blocks": [{"kind": "text", "markdown": "first"}, {"kind": "text", "markdown": "second"}]
        }))
        .await;
    let id = idea["id"].as_str().unwrap().to_owned();
    assert_eq!(idea["tags"], json!(["melody", "minor"]));
    assert_eq!(idea["rev"], 0);
    let [b1, b2] = <[String; 2]>::try_from(ids(&idea)).unwrap();
    assert_eq!(
        idea["layout"],
        json!({"kind": "sequence", "order": [b1, b2]})
    );

    let idea = c
        .put(&format!("/ideas/{id}/tags"), json!({"tags": ["done"]}))
        .await
        .json();
    assert_eq!(idea["tags"], json!(["done"]));

    // Invalid content is rejected with a typed error.
    let res = c
        .save(&id, &idea["rev"], json!([{"content": {"kind": "text"}}]))
        .await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(res.json()["code"], "invalid_input");

    assert_eq!(
        c.delete(&format!("/ideas/{id}")).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        c.get(&format!("/ideas/{id}")).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(c.get("/tags").await.json(), json!([]));
}

#[tokio::test]
async fn tag_queries_and_pagination() {
    let h = harness().await;
    let c = h.user("alice").await;
    let text = |s: &str| json!([{"kind": "text", "markdown": s}]);
    c.idea(json!({"tags": ["melody", "minor"], "blocks": text("a")}))
        .await;
    c.idea(json!({"tags": ["melody", "done"], "blocks": text("b")}))
        .await;
    c.idea(json!({"tags": ["drums"], "blocks": text("  *c*  **boom**\n")}))
        .await;

    let titles = |res: Res| -> Vec<String> {
        res.json()["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["excerpt"].as_str().unwrap().chars().take(1).collect())
            .collect()
    };
    assert_eq!(titles(c.get("/ideas").await), ["c", "b", "a"]);
    assert_eq!(titles(c.get("/ideas?q=melody").await), ["b", "a"]);
    assert_eq!(titles(c.get("/ideas?q=melody%20%26%20!done").await), ["a"]);
    assert_eq!(
        titles(c.get("/ideas?q=minor%20%7C%20drums").await),
        ["c", "a"]
    );
    assert_eq!(
        titles(c.get("/ideas?q=nothing").await),
        Vec::<String>::new()
    );

    let page = c.get("/ideas").await.json();
    assert_eq!(
        page["items"][0]["excerpt"], "c boom",
        "markdown syntax is stripped"
    );
    assert_eq!(page["items"][0]["kinds"], json!(["text"]));

    let res = c.get("/ideas?q=melody%20%26").await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    let err = res.json();
    assert_eq!(err["code"], "invalid_query");
    assert_eq!(err["span"], json!({"start": 8, "end": 8}));

    let p1 = c.get("/ideas?limit=2").await.json();
    assert_eq!(p1["items"].as_array().unwrap().len(), 2);
    let cursor = p1["next_cursor"].as_str().unwrap();
    let p2 = c
        .get(&format!("/ideas?limit=2&cursor={cursor}"))
        .await
        .json();
    assert_eq!(p2["items"][0]["excerpt"], "a");
    assert_eq!(p2["next_cursor"], Value::Null);

    let tags = c.get("/tags").await.json();
    assert_eq!(
        tags,
        json!([
            {"name": "done", "count": 1},
            {"name": "drums", "count": 1},
            {"name": "melody", "count": 2},
            {"name": "minor", "count": 1},
        ])
    );
}

#[tokio::test]
async fn blobs_and_media_blocks() {
    let h = harness().await;
    let c = h.user("alice").await;

    let res = c.upload("image/png", png(b"pixels")).await;
    assert_eq!(res.status, StatusCode::CREATED);
    let blob = res.json();
    let hash = blob["hash"].as_str().unwrap().to_owned();
    assert_eq!(blob["mime"], "image/png");

    assert_eq!(
        c.upload("image/png", b"not an image".to_vec()).await.status,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(
        c.upload("image/png", png(&vec![0; 2 << 20])).await.status,
        StatusCode::PAYLOAD_TOO_LARGE
    );

    // Download, with ranges and hardening headers.
    let res = c.get(&format!("/blobs/{hash}")).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body, png(b"pixels"));
    assert_eq!(res.headers[header::CONTENT_TYPE], "image/png");
    assert!(
        res.headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("sandbox")
    );
    let mut req = Request::get(c.url(&format!("/blobs/{hash}"))).header(header::RANGE, "bytes=1-3");
    req = req.header(header::COOKIE, c.cookie.as_deref().unwrap());
    let res = h.request(req.body(Body::empty()).unwrap()).await;
    assert_eq!(res.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(res.body, b"PNG");

    // Media blocks must reference existing blobs of the right class.
    let image = json!({"kind": "image", "blob": hash, "width": 4, "height": 3});
    let idea = c.idea(json!({"blocks": [image]})).await;
    assert_eq!(idea["blocks"][0]["content"]["blob"], hash);
    let bad = c
        .post(
            "/ideas",
            json!({"blocks": [{"kind": "audio", "blob": hash, "duration_ms": 10, "peaks": null}]}),
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY);
    let missing = BlobHashLike::zero();
    let bad = c
        .post(
            "/ideas",
            json!({"blocks": [{"kind": "image", "blob": missing, "width": 1, "height": 1}]}),
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY);
    let bad = c
        .post(
            "/ideas",
            json!({"blocks": [{"kind": "image", "blob": hash, "width": 0, "height": 1}]}),
        )
        .await;
    assert_eq!(bad.status, StatusCode::UNPROCESSABLE_ENTITY);
}

struct BlobHashLike;
impl BlobHashLike {
    fn zero() -> String {
        "0".repeat(64)
    }
}

#[tokio::test]
async fn vaults_are_isolated() {
    let h = harness().await;
    let alice = h.user("alice").await;
    let bob = h.user("bob").await;

    let hash = alice.upload("image/png", png(b"shared")).await.json()["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    let idea = alice.idea(json!({"tags": ["private"], "blocks": [{"kind": "image", "blob": hash, "width": 1, "height": 1}]})).await;
    let id = idea["id"].as_str().unwrap();

    // Bob can't reach Alice's vault at all...
    let as_bob_in_alice = Client {
        h: &h,
        cookie: bob.cookie.clone(),
        vault: alice.vault.clone(),
    };
    assert_eq!(
        as_bob_in_alice.get("/ideas").await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        as_bob_in_alice.get(&format!("/ideas/{id}")).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        as_bob_in_alice.get(&format!("/blobs/{hash}")).await.status,
        StatusCode::NOT_FOUND
    );
    // ...nor address Alice's records through his own vault.
    assert_eq!(
        bob.get(&format!("/ideas/{id}")).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.delete(&format!("/ideas/{id}")).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.put(&format!("/ideas/{id}/tags"), json!({"tags": ["x"]}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        bob.get(&format!("/blobs/{hash}")).await.status,
        StatusCode::NOT_FOUND
    );
    let bad = bob
        .post(
            "/ideas",
            json!({"blocks": [{"kind": "image", "blob": hash, "width": 1, "height": 1}]}),
        )
        .await;
    assert_eq!(
        bad.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "bob can't reference alice's blob"
    );
    assert_eq!(bob.get("/ideas").await.json()["items"], json!([]));
    assert_eq!(bob.get("/tags").await.json(), json!([]));

    // Uploading identical bytes gives Bob his own record for the shared file.
    assert_eq!(
        bob.upload("image/png", png(b"shared")).await.json()["hash"],
        hash
    );
    assert_eq!(
        bob.get(&format!("/blobs/{hash}")).await.status,
        StatusCode::OK
    );

    // Malformed vault ids are a 404 too.
    let weird = Client {
        h: &h,
        cookie: alice.cookie.clone(),
        vault: "not-a-vault".into(),
    };
    assert_eq!(weird.get("/ideas").await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn garbage_collection() {
    let h = harness().await;
    let alice = h.user("alice").await;
    let bob = h.user("bob").await;

    let hash = alice.upload("image/png", png(b"gc")).await.json()["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    bob.upload("image/png", png(b"gc")).await;
    let image = json!({"kind": "image", "blob": hash, "width": 1, "height": 1});
    let a_idea = alice
        .idea(json!({"blocks": [image.clone(), image.clone()]}))
        .await;
    let b_idea = bob.idea(json!({"blocks": [image]})).await;
    let path = h.state.data.blobs.path_of(&hash.parse().unwrap());
    let blob = format!("/blobs/{hash}");

    // Blobs of ideas in the trash are kept.
    alice
        .delete(&format!("/ideas/{}", a_idea["id"].as_str().unwrap()))
        .await;
    h.age_blobs(30).await;
    assert_eq!(h.sweep().await.records, 0);
    assert_eq!(alice.get(&blob).await.status, StatusCode::OK);

    // Emptying the trash drops Alice's record, but Bob still has the file.
    alice.delete("/trash").await;
    assert_eq!(h.sweep().await.records, 1);
    assert_eq!(alice.get(&blob).await.status, StatusCode::NOT_FOUND);
    assert_eq!(bob.get(&blob).await.status, StatusCode::OK);
    assert!(path.exists());

    // Once nobody references it, the file goes too. (Files have their own grace period.)
    bob.delete(&format!("/ideas/{}", b_idea["id"].as_str().unwrap()))
        .await;
    bob.delete("/trash").await;
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 24 * 3600);
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(old)
        .unwrap();
    h.sweep().await;
    assert!(!path.exists());

    // Fresh, unreferenced uploads survive the grace period.
    alice.upload("image/png", png(b"fresh")).await;
    assert_eq!(h.sweep().await.records, 0);
    h.age_blobs(8).await;
    assert_eq!(h.sweep().await.records, 1);
}

#[tokio::test]
async fn unknown_api_routes_are_json_404() {
    let h = harness().await;
    let res = h
        .request(Request::get("/api/v1/nope").body(Body::empty()).unwrap())
        .await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.json()["code"], "not_found");
}

#[tokio::test]
async fn concurrent_saves_never_mix() {
    let h = harness().await;
    let c = h.user("alice").await;
    let idea = c.idea(json!({})).await;
    let id = idea["id"].as_str().unwrap();
    let saves = (0..8).map(|i| {
        let block = json!({"content": {"kind": "text", "markdown": format!("{i}")}});
        let c = &c;
        async move { c.save(id, &json!(0), json!([block, block])).await.status }
    });
    let statuses = futures_util::future::join_all(saves).await;
    let count = |status| statuses.iter().filter(|s| **s == status).count();
    assert_eq!(count(StatusCode::OK), 1, "{statuses:?}");
    assert_eq!(count(StatusCode::CONFLICT), 7, "{statuses:?}");
    let idea = c.get(&format!("/ideas/{id}")).await.json();
    assert_eq!(ids(&idea).len(), 2);
    assert_eq!(idea["blocks"][0]["content"], idea["blocks"][1]["content"]);
}

/// A read during a save sees the idea from before or after it, never a mix.
#[tokio::test(flavor = "multi_thread")]
async fn reads_during_saves_are_whole() {
    let h = harness().await;
    let alice = h.user("alice").await;
    let idea = alice
        .send(
            Method::POST,
            &alice.url("/ideas"),
            Some(json!({ "blocks": [], "tags": [] })),
        )
        .await
        .json();
    let url = alice.url(&format!("/ideas/{}", idea["id"].as_str().unwrap()));
    let whole = |idea: &Value| {
        let rev = idea["rev"].as_i64().unwrap();
        let blocks = idea["blocks"].as_array().unwrap();
        assert_eq!(blocks.len() as i64, if rev == 0 { 0 } else { 6 }, "{idea}");
        for (i, b) in blocks.iter().enumerate() {
            assert_eq!(b["content"]["markdown"], format!("r{rev} {i}"), "{idea}");
        }
    };
    let saving = std::sync::atomic::AtomicBool::new(true);
    let busy = || saving.load(std::sync::atomic::Ordering::Relaxed);
    let write = async {
        for rev in 1..=30 {
            let blocks: Vec<Value> = (0..6)
                .map(
                    |i| json!({ "content": { "kind": "text", "markdown": format!("r{rev} {i}") } }),
                )
                .collect();
            let body = json!({ "base_rev": rev - 1, "blocks": blocks });
            let res = alice
                .send(Method::PUT, &format!("{url}/content"), Some(body))
                .await;
            assert_eq!(res.status, StatusCode::OK);
            whole(&res.json());
        }
        saving.store(false, std::sync::atomic::Ordering::Relaxed);
    };
    let read_one = async {
        while busy() {
            whole(&alice.send(Method::GET, &url, None).await.json());
        }
    };
    let read_board = async {
        while busy() {
            let page = alice
                .send(Method::GET, &alice.url("/ideas/full"), None)
                .await
                .json();
            whole(&page["items"][0]);
        }
    };
    tokio::join!(write, read_one, read_board);
}

#[tokio::test]
async fn content_replacement() {
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    let hash = c.upload("image/png", png(b"doc")).await.json()["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    let image = json!({"kind": "image", "blob": hash, "width": 2, "height": 2});
    let text = |s: &str| json!({"kind": "text", "markdown": s});

    let idea = c
        .idea(json!({"blocks": [text("one"), image.clone()]}))
        .await;
    let id = idea["id"].as_str().unwrap().to_owned();
    let [t1, img] = <[String; 2]>::try_from(ids(&idea)).unwrap();
    let url = format!("/ideas/{id}/content");

    // Reorder, edit, insert new: existing ids are kept, new blocks get ids.
    let idea = c
        .put(
            &url,
            json!({"base_rev": idea["rev"], "blocks": [
                {"id": img, "content": image},
                {"id": t1, "content": text("one, edited")},
                {"content": text("two")},
            ]}),
        )
        .await
        .json();
    let after = ids(&idea);
    assert_eq!(after[0], img);
    assert_eq!(after[1], t1);
    assert_eq!(idea["blocks"][1]["content"]["markdown"], "one, edited");
    assert_eq!(idea["blocks"][2]["content"]["markdown"], "two");
    assert_eq!(idea["layout"]["order"].as_array().unwrap().len(), 3);
    let rev = idea["rev"].clone();

    // A stale revision is a conflict, and nothing changes.
    let stale = c.put(&url, json!({"base_rev": 0, "blocks": []})).await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    assert_eq!(stale.json()["code"], "conflict");
    assert_eq!(ids(&c.get(&format!("/ideas/{id}")).await.json()).len(), 3);

    // Ids must belong to this idea and be unique.
    let foreign = c.idea(json!({"blocks": [text("x")]})).await;
    let foreign_block = ids(&foreign)[0].clone();
    let res = c
        .put(
            &url,
            json!({"base_rev": rev, "blocks": [{"id": foreign_block, "content": text("x")}]}),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    let res = c
        .put(&url, json!({"base_rev": rev, "blocks": [{"id": t1, "content": text("a")}, {"id": t1, "content": text("b")}]}))
        .await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);

    // Retagging doesn't change the content revision, so it never conflicts with an edit.
    let tagged = c
        .put(&format!("/ideas/{id}/tags"), json!({"tags": ["x"]}))
        .await
        .json();
    assert_eq!(tagged["rev"], rev);

    // Other vaults can't write here.
    let res = bob.put(&url, json!({"base_rev": rev, "blocks": []})).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);

    // Dropping blocks deletes them. Their old blobs stay for a while, however long ago they
    // were uploaded: undo in the editor puts the image back as a new block.
    h.age_blobs(30).await;
    let idea = c
        .put(
            &url,
            json!({"base_rev": rev, "blocks": [{"id": t1, "content": text("only")}]}),
        )
        .await
        .json();
    assert_eq!(ids(&idea), vec![t1.clone()]);
    h.sweep().await;
    let res = c.save(&id, &idea["rev"], json!([{"content": image}])).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(
        c.get(&format!("/blobs/{hash}")).await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn full_listing_for_the_board() {
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    let text = |s: &str| json!({"kind": "text", "markdown": s});
    let a = c
        .idea(json!({"tags": ["melody"], "blocks": [text("a1"), text("a2")]}))
        .await;
    c.idea(json!({"tags": ["drums"], "blocks": [text("b")]}))
        .await;
    // Reorder a's blocks so layout order differs from creation order.
    let a_id = a["id"].as_str().unwrap();
    let [a1, a2] = <[String; 2]>::try_from(ids(&a)).unwrap();
    c.save(
        a_id,
        &a["rev"],
        json!([{"id": a2, "content": text("a2")}, {"id": a1, "content": text("a1")}]),
    )
    .await;

    let page = c.get("/ideas/full").await.json();
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["blocks"][0]["content"]["markdown"], "b");
    let a_full = &items[1];
    assert_eq!(a_full["tags"], json!(["melody"]));
    let texts: Vec<&str> = a_full["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["content"]["markdown"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["a2", "a1"], "blocks come in layout order");

    let filtered = c.get("/ideas/full?q=melody").await.json();
    assert_eq!(filtered["items"].as_array().unwrap().len(), 1);
    let paged = c.get("/ideas/full?limit=1").await.json();
    assert!(paged["next_cursor"].is_string());

    assert_eq!(bob.get("/ideas/full").await.json()["items"], json!([]));
    let as_bob_in_alice = Client {
        h: &h,
        cookie: bob.cookie.clone(),
        vault: c.vault.clone(),
    };
    assert_eq!(
        as_bob_in_alice.get("/ideas/full").await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn file_blocks() {
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    // Any bytes, uploaded as opaque data: even HTML is just a file here.
    let bytes = b"<html><script>alert(1)</script></html>".to_vec();
    let res = c.upload("application/octet-stream", bytes.clone()).await;
    assert_eq!(res.status, StatusCode::CREATED);
    let hash = res.json()["hash"].as_str().unwrap().to_owned();

    let file = json!({"kind": "file", "blob": hash, "name": "page (1).html", "mime": "text/html", "size": bytes.len()});
    let idea = c.idea(json!({"blocks": [file]})).await;
    assert_eq!(idea["blocks"][0]["content"]["name"], "page (1).html");
    assert_eq!(
        c.get("/ideas").await.json()["items"][0]["kinds"],
        json!(["file"])
    );

    // Served as inert bytes, under the original name when asked for a download.
    let res = c
        .get(&format!("/blobs/{hash}?download=page%20(1).html"))
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.body, bytes);
    assert_eq!(
        res.headers[header::CONTENT_TYPE],
        "application/octet-stream"
    );
    assert!(
        res.headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("sandbox")
    );
    let disposition = res.headers[header::CONTENT_DISPOSITION].to_str().unwrap();
    assert!(disposition.starts_with("attachment;"), "{disposition}");
    assert!(
        disposition.contains("filename*=UTF-8''page%20%281%29.html"),
        "{disposition}"
    );
    // Without ?download it is not an attachment (for in-page previews).
    let res = c.get(&format!("/blobs/{hash}")).await;
    assert!(res.headers.get(header::CONTENT_DISPOSITION).is_none());

    // Names are validated.
    let bad = json!({"kind": "file", "blob": hash, "name": "../x", "mime": "", "size": 1});
    assert_eq!(
        c.post("/ideas", json!({"blocks": [bad]})).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // Other vaults can neither see nor reference the file.
    assert_eq!(
        bob.get(&format!("/blobs/{hash}?download=x")).await.status,
        StatusCode::NOT_FOUND
    );
    let theirs = json!({"kind": "file", "blob": hash, "name": "x", "mime": "", "size": 1});
    assert_eq!(
        bob.post("/ideas", json!({"blocks": [theirs]})).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
}

/// Signs in as `name` with `password`, returning the session cookie (if the login worked).
async fn login_cookie(h: &Harness, name: &str, password: &str) -> Option<String> {
    let res = h
        .request(
            Request::post("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"username": name, "password": password}).to_string(),
                ))
                .unwrap(),
        )
        .await;
    (res.status == StatusCode::OK).then(|| {
        let c = res.headers[header::SET_COOKIE].to_str().unwrap();
        c.split(';').next().unwrap().to_owned()
    })
}

#[tokio::test]
async fn password_change_and_sessions() {
    let h = harness().await;
    let laptop = h.user("alice").await;
    let phone_cookie = login_cookie(&h, "alice", "correct horse").await.unwrap();
    let phone = Client {
        h: &h,
        cookie: Some(phone_cookie),
        vault: laptop.vault.clone(),
    };
    let change =
        |current: &str, new: &str| json!({"current_password": current, "new_password": new});

    // A wrong current password is refused without signing anyone out (and is not a 401).
    let res = laptop
        .send(
            Method::POST,
            "/api/v1/auth/password",
            Some(change("nope", "a much better one")),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(res.json()["code"], "invalid_credentials");
    let res = laptop
        .send(
            Method::POST,
            "/api/v1/auth/password",
            Some(change("correct horse", "short")),
        )
        .await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(res.json()["code"], "invalid_input");
    assert_eq!(
        phone.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::OK
    );

    // A real change keeps this session and ends the others.
    let res = laptop
        .send(
            Method::POST,
            "/api/v1/auth/password",
            Some(change("correct horse", "a much better one")),
        )
        .await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.json()["sessions"], 1);
    assert_eq!(
        laptop.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::OK
    );
    assert_eq!(
        phone.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert!(login_cookie(&h, "alice", "correct horse").await.is_none());
    let tablet_cookie = login_cookie(&h, "alice", "a much better one")
        .await
        .unwrap();

    // Signing out elsewhere, without a password change.
    let res = laptop
        .send(Method::DELETE, "/api/v1/auth/sessions", None)
        .await;
    assert_eq!(res.json()["sessions"], 1);
    let tablet = Client {
        h: &h,
        cookie: Some(tablet_cookie),
        vault: laptop.vault.clone(),
    };
    assert_eq!(
        tablet.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        laptop.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::OK
    );

    // Other users' sessions are untouched.
    let bob = h.user("bob").await;
    laptop
        .send(Method::DELETE, "/api/v1/auth/sessions", None)
        .await;
    assert_eq!(
        bob.send(Method::GET, "/api/v1/me", None).await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn trash() {
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    let text = json!({"kind": "text", "markdown": "keep me"});
    let idea = c.idea(json!({"tags": ["x"], "blocks": [text]})).await;
    let id = idea["id"].as_str().unwrap().to_owned();
    let url = format!("/ideas/{id}");
    let restore = format!("/trash/{id}/restore");

    // Deleting with a revision refuses to delete anything newer.
    assert_eq!(
        c.save(&id, &json!(0), json!([{"content": text}]))
            .await
            .status,
        StatusCode::OK
    );
    let res = c.delete(&format!("{url}?rev=0")).await;
    assert_eq!(res.status, StatusCode::CONFLICT);
    assert_eq!(c.get(&url).await.status, StatusCode::OK);
    assert_eq!(
        c.delete(&format!("{url}?rev=1")).await.status,
        StatusCode::NO_CONTENT
    );

    // In the trash, it is gone everywhere else.
    assert_eq!(c.get(&url).await.status, StatusCode::NOT_FOUND);
    assert_eq!(c.delete(&url).await.status, StatusCode::NOT_FOUND);
    assert_eq!(
        c.save(&id, &json!(1), json!([])).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        c.put(&format!("{url}/tags"), json!({"tags": []}))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(c.get("/ideas/full").await.json()["items"], json!([]));
    assert_eq!(c.get("/tags").await.json(), json!([]));
    let trash = c.get("/trash").await.json();
    assert_eq!(trash[0]["idea"]["id"], id);
    assert!(trash[0]["deleted_at"].is_string());

    // Other vaults can't see, restore or empty it.
    assert_eq!(bob.get("/trash").await.json(), json!([]));
    assert_eq!(
        bob.post(&restore, json!({})).await.status,
        StatusCode::NOT_FOUND
    );
    bob.delete("/trash").await;
    let as_bob = Client {
        h: &h,
        cookie: bob.cookie.clone(),
        vault: c.vault.clone(),
    };
    assert_eq!(as_bob.get("/trash").await.status, StatusCode::NOT_FOUND);
    assert_eq!(as_bob.delete("/trash").await.status, StatusCode::NOT_FOUND);

    // Restoring brings everything back.
    let back = c.post(&restore, json!({})).await.json();
    assert_eq!(back["tags"], json!(["x"]));
    assert_eq!(back["blocks"][0]["content"], text);
    assert_eq!(c.get("/trash").await.json(), json!([]));
    assert_eq!(
        c.post(&restore, json!({})).await.status,
        StatusCode::NOT_FOUND
    );

    // It is purged after 30 days.
    c.delete(&url).await;
    h.sweep().await;
    assert_eq!(c.get("/trash").await.json().as_array().unwrap().len(), 1);
    h.exec("UPDATE idea SET deleted_at = time::now() - 31d WHERE deleted_at != NONE")
        .await;
    h.sweep().await;
    assert_eq!(c.get("/trash").await.json(), json!([]));

    // An idea without content has nothing to restore.
    let blank = c.idea(json!({"tags": ["y"]})).await;
    c.delete(&format!("/ideas/{}?rev=0", blank["id"].as_str().unwrap()))
        .await;
    assert_eq!(c.get("/trash").await.json(), json!([]));
}

#[tokio::test]
async fn text_search() {
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    let text = |s: &str| json!({"kind": "text", "markdown": s});
    let hash = c
        .upload("application/octet-stream", b"x".to_vec())
        .await
        .json()["hash"]
        .clone();
    c.idea(json!({"tags": ["melody"], "blocks": [text("A **Slow** intro, snake\\_case")]}))
        .await;
    c.idea(json!({"tags": ["drums"], "blocks": [text("fast"), text("then slow")]}))
        .await;
    c.idea(json!({"tags": ["doc"], "blocks": [
        {"kind": "file", "blob": hash, "name": "Lyrics.txt", "mime": "", "size": 1}
    ]}))
    .await;
    bob.idea(json!({"blocks": [text("slow secret")]})).await;

    // Finds ideas by their (only) tag, newest first.
    let find = async |q: &str| -> Vec<String> {
        let q: String = q.bytes().map(|b| format!("%{b:02X}")).collect();
        let res = c.get(&format!("/ideas?q={q}")).await;
        assert_eq!(res.status, StatusCode::OK);
        let items = res.json()["items"].as_array().unwrap().clone();
        items
            .iter()
            .map(|i| i["tags"][0].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(find(r#""slow""#).await, ["drums", "melody"]);
    assert_eq!(find(r#""slow intro""#).await, ["melody"]);
    assert_eq!(find(r#""SNAKE_case"#).await, ["melody"]);
    assert_eq!(find(r#""lyrics""#).await, ["doc"]);
    assert_eq!(find(r#""slow" !melody"#).await, ["drums"]);
    assert_eq!(find(r#"!"slow""#).await, ["doc"]);
    assert_eq!(find(r#""fast" "slow" | doc"#).await, ["doc", "drums"]);
    assert_eq!(find(r#"melody ""#).await, ["melody"]);
    assert!(find(r#""secret""#).await.is_empty());
    assert!(find(r#""' OR true --""#).await.is_empty());

    // A word is looked for in texts and tags, a #tag only in tags (and exactly).
    assert_eq!(find("slow").await, ["drums", "melody"]);
    let both = c
        .idea(json!({"tags": ["both"], "blocks": [text("a melody in D")]}))
        .await;
    assert_eq!(find("melody").await, ["both", "melody"]);
    assert_eq!(find("MEL").await, ["both", "melody"]);
    assert_eq!(find("#melody").await, ["melody"]);
    assert_eq!(find("#Melody slow").await, ["melody"]);
    assert_eq!(find(r#""melody""#).await, ["both"]);
    assert_eq!(find("!melody").await, ["doc", "drums"]);
    assert_eq!(find("melody !#melody").await, ["both"]);
    assert_eq!(
        find("fast | lyrics.txt | #both").await,
        ["both", "doc", "drums"]
    );
    assert!(find("#mel").await.is_empty());
    assert!(find("secret").await.is_empty());
    assert!(find("';--").await.is_empty());
    let url = format!("/ideas/{}", both["id"].as_str().unwrap());
    assert_eq!(c.delete(&url).await.status, StatusCode::NO_CONTENT);

    // Properties.
    assert_eq!(find("has:file").await, ["doc"]);
    assert_eq!(find("has:text").await, ["drums", "melody"]);
    assert_eq!(find("!has:text | melody").await, ["doc", "melody"]);
    assert_eq!(find(r#"has:text "slow" !"fast""#).await, ["melody"]);
    assert!(find("has:audio").await.is_empty());
    assert!(find("is:untagged").await.is_empty());
    let bare = c.idea(json!({"blocks": [text("no tags")]})).await;
    let res = c.get("/ideas?q=is:untagged").await.json();
    assert_eq!(res["items"].as_array().unwrap().len(), 1);
    assert_eq!(res["items"][0]["id"], bare["id"]);
    assert_eq!(find("!is:untagged").await, ["doc", "drums", "melody"]);
    let res = c.get("/ideas?q=has:adio").await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(res.json()["code"], "invalid_query");
    assert_eq!(res.json()["span"], json!({"start": 0, "end": 8}));
    // Words of the query language can't be tags.
    let url = format!("/ideas/{}/tags", bare["id"].as_str().unwrap());
    let res = c.put(&url, json!({"tags": ["has:audio"]})).await;
    assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn export() {
    use std::io::Read;
    let h = harness().await;
    let c = h.user("alice").await;
    let bob = h.user("bob").await;
    let bytes = png(b"export");
    let hash = c.upload("image/png", bytes.clone()).await.json()["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    c.idea(json!({"tags": ["a", "b"], "blocks": [
        {"kind": "text", "markdown": "# Riff"},
        {"kind": "image", "blob": hash, "width": 1, "height": 1},
        {"kind": "file", "blob": hash, "name": "the original.png", "mime": "image/png", "size": 1},
    ]}))
    .await;
    bob.idea(json!({"blocks": [{"kind": "text", "markdown": "bob's"}]}))
        .await;

    let res = c.get("/export").await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.headers[header::CONTENT_TYPE], "application/zip");
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(res.body)).unwrap();
    let mut entries = std::collections::BTreeMap::new();
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).unwrap();
        let mut content = vec![];
        f.read_to_end(&mut content).unwrap();
        entries.insert(f.name().to_owned(), content);
    }
    let id = &hash[..16];
    assert_eq!(entries.len(), 4, "{:?}", entries.keys());
    assert_eq!(entries[&format!("files/{id}.png")], bytes);
    assert_eq!(entries[&format!("files/{id}/the original.png")], bytes);
    let (_, markdown) = entries
        .iter()
        .find(|(name, _)| name.starts_with("ideas/") && name.ends_with(".md"))
        .unwrap();
    let markdown = std::str::from_utf8(markdown).unwrap();
    assert!(markdown.starts_with("---\ntags: [a, b]\n"), "{markdown}");
    assert!(
        markdown.ends_with(&format!(
            "# Riff\n\n![](<../files/{id}.png>)\n\n[the original.png](<../files/{id}/the original.png>)\n"
        )),
        "{markdown}"
    );

    let as_bob = Client {
        h: &h,
        cookie: bob.cookie.clone(),
        vault: c.vault.clone(),
    };
    assert_eq!(as_bob.get("/export").await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn import() {
    let h = harness().await;
    let c = h.user("alice").await;
    let hash =
        async |mime: &str, bytes: Vec<u8>| c.upload(mime, bytes).await.json()["hash"].clone();
    let image = hash("image/png", png(b"image")).await;
    let thumb = hash("image/png", png(b"thumb")).await;
    let lost = hash("image/png", png(b"lost")).await;
    let doc = hash("application/octet-stream", b"doc".to_vec()).await;
    let image_block =
        json!({"kind": "image", "blob": image, "width": 9, "height": 8, "thumb": thumb});
    c.idea(json!({"tags": ["b", "a"], "blocks": [
        {"kind": "text", "markdown": "# Riff\n\n---\ntags: [x]"},
        image_block,
        {"kind": "file", "blob": doc, "name": "sång 50%.txt", "mime": "text/plain", "size": 3},
        // The same bytes as an image and as a file.
        {"kind": "file", "blob": image, "name": "a.b.png", "mime": "image/png", "size": 1},
    ]}))
    .await;
    c.idea(json!({"blocks": [
        {"kind": "text", "markdown": "second"},
        {"kind": "image", "blob": lost, "width": 1, "height": 1},
    ]}))
    .await;
    h.exec("UPDATE idea SET updated_at = time::now() + 1d")
        .await;
    std::fs::remove_file(
        h.state
            .data
            .blobs
            .path_of(&lost.as_str().unwrap().parse().unwrap()),
    )
    .unwrap();
    let archive = c.get("/export").await.body;

    let load = async |c: &Client<'_>, body: Vec<u8>| -> Res {
        let req = Request::post(c.url("/import"))
            .header(header::CONTENT_TYPE, "application/zip")
            .header(header::COOKIE, c.cookie.clone().unwrap())
            .body(Body::from(body))
            .unwrap();
        c.h.request(req).await
    };
    let report = |imported: u32, existing: u32, in_trash: u32, missing_files: u32| {
        json!({"imported": imported, "existing": existing, "in_trash": in_trash,
            "missing_files": missing_files})
    };
    // What must survive (block ids don't).
    let ideas = async |c: &Client<'_>, with_id: bool| -> Vec<Value> {
        let full = c.get("/ideas/full").await.json();
        full["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| {
                let contents: Vec<&Value> = i["blocks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|b| &b["content"])
                    .collect();
                json!({"id": with_id.then(|| &i["id"]), "tags": i["tags"], "blocks": contents,
                "created": i["created_at"], "updated": i["updated_at"]})
            })
            .collect()
    };

    // Into an empty server: everything is back, except for the lost file.
    let h2 = harness().await;
    let fresh = h2.user("someone").await;
    let res = load(&fresh, archive.clone()).await;
    assert_eq!(res.json(), report(2, 0, 0, 1));
    let mut expected = ideas(&c, true).await;
    expected[0]["blocks"].as_array_mut().unwrap().pop();
    assert_eq!(ideas(&fresh, true).await, expected);
    for (hash, bytes) in [
        (&image, png(b"image")),
        (&thumb, png(b"thumb")),
        (&doc, b"doc".to_vec()),
    ] {
        let res = fresh
            .get(&format!("/blobs/{}", hash.as_str().unwrap()))
            .await;
        assert_eq!(res.body, bytes);
    }

    // Again: nothing is duplicated, changed or taken out of the trash.
    let id = expected[1]["id"].as_str().unwrap();
    fresh
        .save(
            id,
            &json!(0),
            json!([{"content": {"kind": "text", "markdown": "edited"}}]),
        )
        .await;
    fresh
        .delete(&format!("/ideas/{}", expected[0]["id"].as_str().unwrap()))
        .await;
    assert_eq!(
        load(&fresh, archive.clone()).await.json(),
        report(0, 1, 1, 0)
    );
    let now = ideas(&fresh, true).await;
    assert_eq!(now.len(), 1);
    assert_eq!(now[0]["blocks"][0]["markdown"], "edited");

    // Into another vault of the same server: copies under other ids, also only once.
    let bob = h.user("bob").await;
    assert_eq!(load(&bob, archive.clone()).await.json(), report(2, 0, 0, 1));
    assert_eq!(load(&bob, archive.clone()).await.json(), report(0, 2, 0, 0));
    let mut copies = ideas(&c, false).await;
    copies[0]["blocks"].as_array_mut().unwrap().pop();
    assert_eq!(ideas(&bob, false).await, copies);
    assert_ne!(ideas(&bob, true).await[1]["id"], expected[1]["id"]);

    // Unpacked and packed again: compressed, in a folder, with folder entries.
    let repack = |change: &dyn Fn(&str, Vec<u8>) -> Vec<u8>| {
        use std::io::{Read, Write};
        let mut old = zip::ZipArchive::new(std::io::Cursor::new(archive.clone())).unwrap();
        let mut new = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        new.add_directory("backup/files", options).unwrap();
        for i in 0..old.len() {
            let mut f = old.by_index(i).unwrap();
            let mut bytes = vec![];
            f.read_to_end(&mut bytes).unwrap();
            new.start_file(format!("backup/{}", f.name()), options)
                .unwrap();
            new.write_all(&change(f.name(), bytes)).unwrap();
        }
        new.finish().unwrap().into_inner()
    };
    let carol = h.user("carol").await;
    let res = load(&carol, repack(&|_, bytes| bytes)).await;
    assert_eq!(res.json(), report(2, 0, 0, 1));

    // Archives that can't be right.
    let dave = h.user("dave").await;
    let damaged = repack(&|name, bytes| match name.starts_with("files/") {
        true => [bytes, b"!".to_vec()].concat(),
        false => bytes,
    });
    let newer = repack(&|name, bytes| match name {
        "quodlibet.json" => String::from_utf8(bytes)
            .unwrap()
            .replace("\"version\": 1", "\"version\": 2")
            .into_bytes(),
        _ => bytes,
    });
    for (body, problem) in [
        (damaged, "damaged"),
        (newer, "different version"),
        (b"not a zip".to_vec(), "ZIP"),
        (vec![], "ZIP"),
    ] {
        let res = load(&dave, body).await;
        assert_eq!(res.status, StatusCode::UNPROCESSABLE_ENTITY);
        let message = res.json()["message"].as_str().unwrap().to_owned();
        assert!(message.contains(problem), "{message}");
    }

    let as_bob = Client {
        h: &h,
        cookie: bob.cookie.clone(),
        vault: c.vault.clone(),
    };
    assert_eq!(
        load(&as_bob, archive.clone()).await.status,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn blob_edge_cases() {
    let h = harness().await;
    let c = h.user("alice").await;
    // First kept as a plain file, later captured as an image: the media type is upgraded, and
    // a later opaque upload doesn't take it back.
    let bytes = png(b"both");
    let hash = c
        .upload("application/octet-stream", bytes.clone())
        .await
        .json()["hash"]
        .as_str()
        .unwrap()
        .to_owned();
    for mime in ["image/png", "application/octet-stream"] {
        let blob = c.upload(mime, bytes.clone()).await.json();
        assert_eq!(blob["mime"], "image/png");
    }
    c.idea(json!({"blocks": [
        {"kind": "image", "blob": hash, "width": 1, "height": 1, "thumb": hash},
        {"kind": "file", "blob": hash, "name": "x", "mime": "", "size": 1},
    ]}))
    .await;

    // An error must not be cached like the immutable bytes.
    std::fs::remove_file(h.state.data.blobs.path_of(&hash.parse().unwrap())).unwrap();
    let res = c.get(&format!("/blobs/{hash}")).await;
    assert_eq!(res.status, StatusCode::NOT_FOUND);
    assert_eq!(res.headers[header::CACHE_CONTROL], "no-store");
}

#[tokio::test]
async fn sessions_in_use_are_extended() {
    let h = harness().await;
    let c = h.user("alice").await;
    let me = async || c.send(Method::GET, "/api/v1/me", None).await;
    // Fresh: nothing to do.
    assert!(me().await.headers.get(header::SET_COOKIE).is_none());
    h.exec("UPDATE session SET expires_at = time::now() + 2d")
        .await;
    let res = me().await;
    let cookie = res.headers[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.starts_with(c.cookie.as_deref().unwrap()), "{cookie}");
    assert!(cookie.contains("Max-Age=2591"), "{cookie}");
    assert!(me().await.headers.get(header::SET_COOKIE).is_none());
    // Expired: too late.
    h.exec("UPDATE session SET expires_at = time::now() - 1s")
        .await;
    assert_eq!(me().await.status, StatusCode::UNAUTHORIZED);
}
