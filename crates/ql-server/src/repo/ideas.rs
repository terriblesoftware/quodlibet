//! Ideas, their blocks and their tags.
//!
//! Consistency model: the `idea.layout` must always place exactly the idea's blocks. The only
//! operation that changes either is [`set_content`], which commits both in one transaction
//! guarded by `WHERE rev = $rev`. On a concurrent change the guard throws, the transaction
//! rolls back, and the operation retries from a fresh read.
//!
//! Deleted ideas go to the trash (`deleted_at`), and are gone for every other operation.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use ql_core::block::BlockContent;
use ql_core::ids::{BlobHash, BlockId, IdeaId};
use ql_core::layout::Layout;
use ql_core::query::{self, Expr};
use ql_core::tag::TagName;
use serde::{Deserialize, Serialize};
use surrealdb::IndexedResults;
use surrealdb::types::{RecordId, SurrealValue};

use crate::access::VaultAccess;
use crate::error::{Error, Result};
use crate::model::{
    Block, CreateIdea, FullIdeaPage, Idea, IdeaPage, IdeaSummary, ListIdeasQuery, SetContent,
    TrashedIdea,
};
use crate::repo::import::substitute_id;
use crate::repo::{Data, blobs, new_id};

const CONFLICT: &str = "ql:conflict";
const STALE: &str = "ql:stale";
const NOT_FOUND: &str = "ql:not_found";
/// How long deleted ideas can be restored.
pub const TRASH_KEEP: chrono::Duration = chrono::Duration::days(30);
const MAX_ATTEMPTS: usize = 8;
const MAX_TAGS: usize = 64;
const EXCERPT_CHARS: usize = 240;

const IDEA_FIELDS: &str =
    "record::id(id) AS id, ->tagged->tag.name AS tags, layout, rev, created_at, updated_at";
const BLOCK_FIELDS: &str = "record::id(id) AS id, content, created_at, updated_at";

/// Bumps `rev` and sets the new layout, or throws if the idea changed since it was read.
const GUARD: &str = "
    LET $updated = UPDATE $idea SET layout = $layout, rev = rev + 1, updated_at = time::now()
        WHERE rev = $rev AND vault = $vault AND deleted_at = NONE;
    IF array::len($updated) == 0 { THROW 'ql:conflict' };";

fn idea_rid(id: &IdeaId) -> RecordId {
    RecordId::new(IdeaId::TABLE, id.as_str())
}

#[derive(SurrealValue)]
struct IdeaRow {
    id: IdeaId,
    tags: Vec<TagName>,
    layout: Layout,
    rev: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

/// Rejects tags that the filter couldn't find.
pub fn check_tags(tags: &[TagName]) -> Result<()> {
    if let Some(t) = tags.iter().find(|t| t.is_reserved()) {
        return Err(Error::invalid(format!(
            "`{t}` can't be a tag: `has:` and `is:` have a meaning in the filter"
        )));
    }
    Ok(())
}

fn normalize_tags(tags: Vec<TagName>) -> Result<Vec<TagName>> {
    check_tags(&tags)?;
    let mut tags: Vec<TagName> = tags
        .into_iter()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if tags.len() > MAX_TAGS {
        return Err(Error::invalid(format!(
            "an idea can have at most {MAX_TAGS} tags"
        )));
    }
    tags.sort();
    Ok(tags)
}

/// Orders blocks by the layout. Blocks the layout does not place (which the consistency
/// model rules out) are appended rather than hidden, and logged.
fn assemble(row: IdeaRow, blocks: Vec<Block>) -> Idea {
    let mut by_id: HashMap<BlockId, Block> =
        blocks.into_iter().map(|b| (b.id.clone(), b)).collect();
    let mut ordered: Vec<Block> = row
        .layout
        .blocks()
        .iter()
        .filter_map(|id| by_id.remove(id))
        .collect();
    if !by_id.is_empty() {
        tracing::warn!(idea = %row.id, count = by_id.len(), "blocks missing from layout");
        let mut rest: Vec<Block> = by_id.into_values().collect();
        rest.sort_by(|a, b| a.id.cmp(&b.id));
        ordered.extend(rest);
    }
    let mut tags = row.tags;
    tags.sort();
    Idea {
        id: row.id,
        tags,
        layout: row.layout,
        blocks: ordered,
        rev: row.rev,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

/// Which ideas a reader is after.
#[derive(Clone, Copy)]
enum Shelf {
    Kept,
    Trash,
}

#[derive(SurrealValue)]
struct Snapshot {
    ideas: Vec<IdeaRow>,
    blocks: Vec<BlockRow>,
}

#[derive(SurrealValue)]
struct BlockRow {
    idea: IdeaId,
    id: BlockId,
    content: BlockContent,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

/// Reads whole ideas, in the order of `ids` (without those that are gone). The only way to read
/// blocks: layouts and blocks come from one statement, hence from the same moment. Read
/// separately, a save in between would leave blocks that the layout doesn't place.
async fn read(
    data: &Data,
    access: &VaultAccess,
    ids: impl IntoIterator<Item = &IdeaId>,
    shelf: Shelf,
) -> Result<Vec<Idea>> {
    let rids: Vec<RecordId> = ids.into_iter().map(idea_rid).collect();
    let condition = match shelf {
        Shelf::Kept => "deleted_at = NONE",
        Shelf::Trash => "deleted_at != NONE",
    };
    let snapshot: Option<Snapshot> = data
        .db
        .query(format!(
            "RETURN {{
                ideas: (SELECT {IDEA_FIELDS} FROM $ideas WHERE vault = $vault AND {condition}),
                blocks: (SELECT record::id(idea) AS idea, {BLOCK_FIELDS} FROM block
                    WHERE vault = $vault AND idea IN $ideas)
            }}"
        ))
        .bind(("vault", access.vault_rid()))
        .bind(("ideas", rids))
        .await?
        .take(0)?;
    let Some(Snapshot { ideas, blocks }) = snapshot else {
        return Ok(vec![]);
    };
    let mut by_idea: HashMap<IdeaId, Vec<Block>> = HashMap::new();
    for b in blocks {
        by_idea.entry(b.idea).or_default().push(Block {
            id: b.id,
            content: b.content,
            created_at: b.created_at,
            updated_at: b.updated_at,
        });
    }
    // (Selecting from a list of records keeps its order.)
    Ok(ideas
        .into_iter()
        .map(|row| {
            let blocks = by_idea.remove(&row.id).unwrap_or_default();
            assemble(row, blocks)
        })
        .collect())
}

pub async fn get(data: &Data, access: &VaultAccess, id: &IdeaId) -> Result<Idea> {
    read(data, access, [id], Shelf::Kept)
        .await?
        .pop()
        .ok_or(Error::NotFound)
}

/// Markdown syntax that text search looks through, so `slow intro` finds `**slow** intro`
/// (and `a_b` finds the escaped `a\_b`).
const IGNORED_IN_SEARCH: [char; 3] = ['\\', '*', '`'];

/// A query compiled to SurrealQL. Tag names and texts are always bound as parameters, never
/// spliced into the query text.
#[derive(Default)]
struct Filter {
    /// Statements to run first: `$hits{n}`, the ideas having a certain block, and
    /// `$tags_text{n}`, the tags containing a word.
    prelude: Vec<String>,
    tags: Vec<(String, TagName)>,
    texts: Vec<(String, String)>,
}

impl Filter {
    /// Returns a condition over the current `idea` row.
    fn compile(&mut self, expr: &Expr) -> String {
        match expr {
            Expr::Any => "true".to_owned(),
            Expr::Tag(t) => {
                let name = format!("tag{}", self.tags.len());
                self.tags.push((name.clone(), t.clone()));
                format!("(${name} IN ->tagged->tag.name)")
            }
            Expr::Text(text) => self.containing(text),
            Expr::Word(word) => {
                let name = format!("text{}", self.texts.len());
                self.texts.push((name.clone(), word.clone()));
                self.prelude.push(format!(
                    "LET $tags_{name} = SELECT VALUE id FROM tag
                        WHERE vault = $vault AND string::contains(name, ${name});"
                ));
                let in_text = self.containing(word);
                format!("({in_text} OR ->tagged->tag ANYINSIDE $tags_{name})")
            }
            Expr::Has(kind) => self.with_block(kind.as_str().to_owned(), |param| {
                format!("content.kind = {param}")
            }),
            Expr::Untagged => "(array::len(->tagged->tag) = 0)".to_owned(),
            Expr::Not(e) => format!("!{}", self.compile(e)),
            Expr::And(a, b) => format!("({} AND {})", self.compile(a), self.compile(b)),
            Expr::Or(a, b) => format!("({} OR {})", self.compile(a), self.compile(b)),
        }
    }

    /// The idea has `text` in its text, or in the name of a file.
    fn containing(&mut self, text: &str) -> String {
        let text = text.to_lowercase().replace(IGNORED_IN_SEARCH, "");
        self.with_block(text, |param| {
            format!(
                r"string::contains(
                    string::lowercase(string::replace(
                        content.markdown ?? content.name ?? '', /[\\*`]/, ''
                    )),
                    {param}
                )"
            )
        })
    }

    /// The idea has a block for which `condition` holds, given the parameter bound to `value`.
    fn with_block(&mut self, value: String, condition: impl Fn(&str) -> String) -> String {
        let n = self.texts.len();
        let param = format!("text{n}");
        self.prelude.push(format!(
            "LET $hits{n} = SELECT VALUE idea FROM block WHERE vault = $vault AND {};",
            condition(&format!("${param}"))
        ));
        self.texts.push((param, value));
        format!("(id IN $hits{n})")
    }
}

/// The ids of one page of ideas matching a list query, newest first, plus the next page's cursor.
async fn page_ids(
    data: &Data,
    access: &VaultAccess,
    q: &ListIdeasQuery,
) -> Result<(Vec<IdeaId>, Option<IdeaId>)> {
    let expr = query::parse(&q.q)?;
    let limit = q.limit.unwrap_or(50).clamp(1, 200) as usize;

    let mut filter = Filter::default();
    let mut conditions = vec!["vault = $vault".to_owned(), "deleted_at = NONE".to_owned()];
    if q.cursor.is_some() {
        conditions.push("id < $cursor".to_owned());
    }
    if let Some(expr) = &expr {
        conditions.push(filter.compile(expr));
    }
    let sql = format!(
        "{} SELECT record::id(id) AS id FROM idea WHERE {} ORDER BY id DESC LIMIT $limit",
        filter.prelude.concat(),
        conditions.join(" AND ")
    );

    let mut query = data
        .db
        .query(sql)
        .bind(("vault", access.vault_rid()))
        // One extra row tells us whether another page exists.
        .bind(("limit", (limit + 1) as i64));
    if let Some(cursor) = &q.cursor {
        query = query.bind(("cursor", idea_rid(cursor)));
    }
    for bind in filter.tags {
        query = query.bind(bind);
    }
    for bind in filter.texts {
        query = query.bind(bind);
    }
    let mut ids: Vec<IdeaId> = query.await?.take((filter.prelude.len(), "id"))?;

    let next_cursor = if ids.len() > limit {
        ids.truncate(limit);
        ids.last().cloned()
    } else {
        None
    };
    Ok((ids, next_cursor))
}

/// Like [`list`], but every idea comes with all of its blocks (for the board view).
pub async fn list_full(
    data: &Data,
    access: &VaultAccess,
    q: &ListIdeasQuery,
) -> Result<FullIdeaPage> {
    let (ids, next_cursor) = page_ids(data, access, q).await?;
    let items = read(data, access, &ids, Shelf::Kept).await?;
    Ok(FullIdeaPage { items, next_cursor })
}

pub async fn list(data: &Data, access: &VaultAccess, q: &ListIdeasQuery) -> Result<IdeaPage> {
    let (ids, next_cursor) = page_ids(data, access, q).await?;
    let items = read(data, access, &ids, Shelf::Kept)
        .await?
        .into_iter()
        .map(|idea| {
            let contents = || idea.blocks.iter().map(|b| &b.content);
            IdeaSummary {
                kinds: contents().map(BlockContent::kind).collect(),
                excerpt: contents().find_map(|c| match c {
                    BlockContent::Text { markdown } => plain_excerpt(markdown, EXCERPT_CHARS),
                    _ => None,
                }),
                id: idea.id,
                tags: idea.tags,
                created_at: idea.created_at,
                updated_at: idea.updated_at,
            }
        })
        .collect();

    Ok(IdeaPage { items, next_cursor })
}

#[derive(Clone, SurrealValue)]
struct NewBlock {
    id: BlockId,
    content: BlockContent,
}

/// Statements (re)linking `$idea` to exactly the tags in `$tags`, creating missing tags.
const SET_TAGS: &str = "
    DELETE tagged WHERE in = $idea;
    FOR $name IN $tags {
        LET $tag = type::record('tag', [$vault_key, $name]);
        IF !record::exists($tag) { CREATE $tag CONTENT { vault: $vault, name: $name }; };
        RELATE $idea->tagged->$tag;
    };";

/// An idea to add as it is, with its own id and dates.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewIdea {
    pub id: IdeaId,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub tags: Vec<TagName>,
    pub blocks: Vec<BlockContent>,
}

pub async fn create(data: &Data, access: &VaultAccess, req: CreateIdea) -> Result<Idea> {
    let id: IdeaId = new_id();
    let now = Utc::now();
    let idea = NewIdea {
        id: id.clone(),
        created_at: now,
        updated_at: now,
        tags: req.tags,
        blocks: req.blocks,
    };
    insert(data, access, idea).await?;
    get(data, access, &id).await
}

/// Where an idea with a certain id already is.
pub enum Presence {
    Here,
    InTrash,
    /// In another vault, so here it needs this other (unused) id.
    ElsewhereAs(IdeaId),
}

#[derive(SurrealValue)]
struct PresenceRow {
    id: IdeaId,
    here: bool,
    trashed: bool,
}

/// Finds out which of `ids` are taken, for adding ideas under their old ids.
pub async fn presence(
    data: &Data,
    access: &VaultAccess,
    ids: impl IntoIterator<Item = &IdeaId>,
) -> Result<HashMap<IdeaId, Presence>> {
    let find = async |ids: Vec<RecordId>| -> Result<Vec<PresenceRow>> {
        Ok(data
            .db
            .query(
                "SELECT record::id(id) AS id, vault = $vault AS here, deleted_at != NONE AS trashed
                 FROM $ids",
            )
            .bind(("vault", access.vault_rid()))
            .bind(("ids", ids))
            .await?
            .take(0)?)
    };
    let here = |row: &PresenceRow| match row.trashed {
        true => Presence::InTrash,
        false => Presence::Here,
    };
    let mut found = HashMap::new();
    let mut elsewhere: HashMap<IdeaId, IdeaId> = HashMap::new();
    for row in find(ids.into_iter().map(idea_rid).collect()).await? {
        if row.here {
            found.insert(row.id.clone(), here(&row));
        } else {
            elsewhere.insert(substitute_id(access.vault(), &row.id), row.id);
        }
    }
    // Those may have been added under their other id before.
    for row in find(elsewhere.keys().map(idea_rid).collect()).await? {
        if let Some(id) = elsewhere.remove(&row.id) {
            found.insert(id, here(&row));
        }
    }
    for (substitute, id) in elsewhere {
        found.insert(id, Presence::ElsewhereAs(substitute));
    }
    Ok(found)
}

/// Adds an idea whose id must not be taken yet (see [`presence`]).
pub async fn insert(data: &Data, access: &VaultAccess, idea: NewIdea) -> Result<()> {
    let tags = normalize_tags(idea.tags)?;
    // Held until the references are committed, so a sweep can't take a blob in between.
    let _guard = data.blobs.lock().await;
    blobs::check_contents(&data.db, access, &idea.blocks).await?;
    let blocks: Vec<NewBlock> = idea
        .blocks
        .into_iter()
        .map(|content| NewBlock {
            id: new_id(),
            content,
        })
        .collect();
    let layout =
        Layout::sequence(blocks.iter().map(|b| b.id.clone()).collect()).map_err(Error::invalid)?;

    retrying(|| async {
        let res = data
            .db
            .query(format!(
                "BEGIN TRANSACTION;
                 CREATE $idea CONTENT {{ vault: $vault, created_by: $user, layout: $layout, created_at: $created_at, updated_at: $updated_at }};
                 FOR $b IN $blocks {{
                     CREATE type::record('block', $b.id) CONTENT {{ vault: $vault, idea: $idea, content: $b.content }};
                 }};
                 {SET_TAGS}
                 COMMIT TRANSACTION;"
            ))
            .bind(("idea", idea_rid(&idea.id)))
            .bind(("created_at", idea.created_at))
            .bind(("updated_at", idea.updated_at))
            .bind(("vault", access.vault_rid()))
            .bind(("vault_key", access.vault().as_str().to_owned()))
            .bind(("user", access.user_rid()))
            .bind(("layout", layout.clone()))
            .bind(("blocks", blocks.clone()))
            .bind(("tags", tags.clone()))
            .await?;
        guarded(res)
    })
    .await
}

pub async fn set_tags(
    data: &Data,
    access: &VaultAccess,
    id: &IdeaId,
    tags: Vec<TagName>,
) -> Result<Idea> {
    let tags = normalize_tags(tags)?;
    retrying(|| async {
        let res = data
            .db
            .query(format!(
                "BEGIN TRANSACTION;
                 LET $updated = UPDATE $idea SET updated_at = time::now()
                     WHERE vault = $vault AND deleted_at = NONE;
                 IF array::len($updated) == 0 {{ THROW '{NOT_FOUND}' }};
                 {SET_TAGS}
                 COMMIT TRANSACTION;"
            ))
            .bind(("idea", idea_rid(id)))
            .bind(("vault", access.vault_rid()))
            .bind(("vault_key", access.vault().as_str().to_owned()))
            .bind(("tags", tags.clone()))
            .await?;
        guarded(res)
    })
    .await?;
    get(data, access, id).await
}

/// Moves an idea to the trash. An idea without content has nothing to restore, so it is
/// deleted right away.
///
/// With `rev`, fails with `conflict` if the idea's content changed since that revision.
pub async fn delete(
    data: &Data,
    access: &VaultAccess,
    id: &IdeaId,
    rev: Option<i64>,
) -> Result<()> {
    retrying(|| async {
        let res = data
            .db
            .query(format!(
                "BEGIN TRANSACTION;
                 LET $current = SELECT VALUE rev FROM $idea WHERE vault = $vault AND deleted_at = NONE;
                 IF array::len($current) == 0 {{ THROW '{NOT_FOUND}' }};
                 IF $check_rev AND $current[0] != $rev {{ THROW '{STALE}' }};
                 IF array::len((SELECT VALUE id FROM block WHERE idea = $idea LIMIT 1)) == 0 {{
                     DELETE tagged WHERE in = $idea;
                     DELETE $idea;
                 }} ELSE {{
                     UPDATE $idea SET deleted_at = time::now();
                 }};
                 COMMIT TRANSACTION;"
            ))
            .bind(("idea", idea_rid(id)))
            .bind(("vault", access.vault_rid()))
            .bind(("check_rev", rev.is_some()))
            .bind(("rev", rev.unwrap_or_default()))
            .await?;
        guarded(res)
    })
    .await
}

#[derive(SurrealValue)]
struct TrashRow {
    id: IdeaId,
    deleted_at: DateTime<Utc>,
}

/// The vault's deleted ideas, most recently deleted first.
pub async fn list_trash(data: &Data, access: &VaultAccess) -> Result<Vec<TrashedIdea>> {
    let deleted: Vec<TrashRow> = data
        .db
        .query("SELECT record::id(id) AS id, deleted_at FROM idea WHERE vault = $vault AND deleted_at != NONE")
        .bind(("vault", access.vault_rid()))
        .await?
        .take(0)?;
    let deleted: HashMap<IdeaId, DateTime<Utc>> =
        deleted.into_iter().map(|r| (r.id, r.deleted_at)).collect();
    let mut trash: Vec<TrashedIdea> = read(data, access, deleted.keys(), Shelf::Trash)
        .await?
        .into_iter()
        .filter_map(|idea| {
            let deleted_at = *deleted.get(&idea.id)?;
            Some(TrashedIdea { idea, deleted_at })
        })
        .collect();
    trash.sort_by_key(|t| std::cmp::Reverse(t.deleted_at));
    Ok(trash)
}

/// Takes an idea out of the trash.
pub async fn restore(data: &Data, access: &VaultAccess, id: &IdeaId) -> Result<Idea> {
    retrying(|| async {
        let res = data
            .db
            .query(format!(
                "BEGIN TRANSACTION;
                 LET $updated = UPDATE $idea SET deleted_at = NONE
                     WHERE vault = $vault AND deleted_at != NONE;
                 IF array::len($updated) == 0 {{ THROW '{NOT_FOUND}' }};
                 COMMIT TRANSACTION;"
            ))
            .bind(("idea", idea_rid(id)))
            .bind(("vault", access.vault_rid()))
            .await?;
        guarded(res)
    })
    .await?;
    get(data, access, id).await
}

/// Deletes the ideas matching `$condition` for good. Their blobs go with the next sweep.
macro_rules! purge {
    ($condition:literal) => {
        concat!(
            "BEGIN TRANSACTION;
             LET $gone = SELECT VALUE id FROM idea WHERE ",
            $condition,
            ";
             DELETE block WHERE idea IN $gone;
             DELETE tagged WHERE in IN $gone;
             DELETE $gone;
             COMMIT TRANSACTION;"
        )
    };
}

/// Deletes everything in the vault's trash for good.
pub async fn empty_trash(data: &Data, access: &VaultAccess) -> Result<()> {
    retrying(|| async {
        let res = data
            .db
            .query(purge!("vault = $vault AND deleted_at != NONE"))
            .bind(("vault", access.vault_rid()))
            .await?;
        guarded(res)
    })
    .await
}

/// Maintenance over every vault: deletes ideas that were in the trash for [`TRASH_KEEP`].
pub async fn purge_old_trash(data: &Data) -> Result<()> {
    retrying(|| async {
        let res = data
            .db
            .query(purge!("deleted_at != NONE AND deleted_at < $cutoff"))
            .bind(("cutoff", Utc::now() - TRASH_KEEP))
            .await?;
        guarded(res)
    })
    .await
}

enum Outcome<T = ()> {
    Done(T),
    Conflict,
}

/// Interprets the results of a transaction that may `THROW` our sentinel errors.
fn guarded(mut res: IndexedResults) -> Result<Outcome> {
    let errors = res.take_errors();
    if errors.is_empty() {
        return Ok(Outcome::Done(()));
    }
    for (i, e) in &errors {
        tracing::debug!(
            statement = i,
            kind = e.kind_str(),
            message = e.message(),
            "transaction error"
        );
    }
    let thrown = |code: &str| {
        errors
            .values()
            .any(|e| e.is_thrown() && e.message().contains(code))
    };
    // Our revision guard, or the storage engine's optimistic write-conflict detection.
    let storage_conflict = errors
        .values()
        .any(|e| e.query_details() == Some(&surrealdb::types::QueryError::TransactionConflict));
    if thrown(CONFLICT) || storage_conflict {
        return Ok(Outcome::Conflict);
    }
    if thrown(NOT_FOUND) {
        return Err(Error::NotFound);
    }
    if thrown(STALE) {
        return Err(stale());
    }
    let (_, first) = errors
        .into_iter()
        .min_by_key(|(i, _)| *i)
        .expect("non-empty");
    Err(first.into())
}

fn stale() -> Error {
    Error::Conflict("this idea was changed elsewhere".into())
}

/// Runs `attempt` until it commits without a revision conflict.
async fn retrying<T, F, Fut>(mut attempt: F) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Outcome<T>>>,
{
    for i in 0..MAX_ATTEMPTS {
        if let Outcome::Done(value) = attempt().await? {
            return Ok(value);
        }
        // Jittered backoff so contending writers spread out.
        let jitter = u64::from(rand::random::<u8>() % 8);
        tokio::time::sleep(std::time::Duration::from_millis((1 << i.min(5)) + jitter)).await;
    }
    Err(Error::Conflict(
        "the idea is being modified concurrently; try again".into(),
    ))
}

/// The text of a markdown string without its syntax, whitespace-collapsed and truncated.
fn plain_excerpt(markdown: &str, max_chars: usize) -> Option<String> {
    use pulldown_cmark::{Event, Parser, TagEnd};
    let mut out = String::new();
    for event in Parser::new(markdown) {
        match event {
            Event::Text(t) | Event::Code(t) => out.push_str(&t),
            Event::SoftBreak
            | Event::HardBreak
            | Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::Item) => out.push(' '),
            _ => {}
        }
        if out.len() > max_chars * 4 {
            break;
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    (!collapsed.is_empty()).then(|| collapsed.chars().take(max_chars).collect())
}

#[derive(SurrealValue)]
struct CurrentRow {
    rev: i64,
    blocks: Vec<NewBlock>,
}

/// Replaces the idea's whole content with `req.blocks`, in order. This is how the editor
/// saves: blocks with an `id` must already belong to the idea and are updated if their content
/// changed; blocks without one are created; blocks left out are deleted.
///
/// `base_rev` is the revision the client edited. If the idea changed since, nothing is written
/// and the request fails with `conflict`, so a stale tab can never silently overwrite newer
/// content.
pub async fn set_content(
    data: &Data,
    access: &VaultAccess,
    idea: &IdeaId,
    req: SetContent,
) -> Result<Idea> {
    // Held until the references are committed, so a sweep can't take a blob in between.
    let _guard = data.blobs.lock().await;
    blobs::check_contents(&data.db, access, req.blocks.iter().map(|b| &b.content)).await?;
    // Ids the client claims are existing blocks of this idea.
    let mut supplied: HashSet<BlockId> = HashSet::new();
    for id in req.blocks.iter().filter_map(|b| b.id.clone()) {
        if !supplied.insert(id.clone()) {
            return Err(Error::invalid(format!("block {id} appears more than once")));
        }
    }
    let wanted: Vec<NewBlock> = req
        .blocks
        .into_iter()
        .map(|b| NewBlock {
            id: b.id.unwrap_or_else(new_id),
            content: b.content,
        })
        .collect();
    let layout =
        Layout::sequence(wanted.iter().map(|b| b.id.clone()).collect()).map_err(Error::invalid)?;

    retrying(|| async {
        let current: CurrentRow = data
            .db
            .query(
                "SELECT rev,
                    (SELECT record::id(id) AS id, content FROM block WHERE idea = $parent.id) AS blocks
                 FROM $idea WHERE vault = $vault AND deleted_at = NONE",
            )
            .bind(("idea", idea_rid(idea)))
            .bind(("vault", access.vault_rid()))
            .await?
            .take::<Option<CurrentRow>>(0)?
            .ok_or(Error::NotFound)?;
        if current.rev != req.base_rev {
            return Err(stale());
        }
        let existing: HashMap<&BlockId, &BlockContent> =
            current.blocks.iter().map(|b| (&b.id, &b.content)).collect();
        if let Some(unknown) = supplied.iter().find(|id| !existing.contains_key(id)) {
            return Err(Error::invalid(format!(
                "block {unknown} is not part of this idea"
            )));
        }
        let mut creates: Vec<NewBlock> = vec![];
        let mut updates: Vec<NewBlock> = vec![];
        for b in &wanted {
            match existing.get(&b.id) {
                None => creates.push(b.clone()),
                Some(old) if **old != b.content => updates.push(b.clone()),
                Some(_) => {}
            }
        }
        let kept: HashSet<&BlockId> = wanted.iter().map(|b| &b.id).collect();
        let deletes: Vec<BlockId> = current
            .blocks
            .iter()
            .filter(|b| !kept.contains(&b.id))
            .map(|b| b.id.clone())
            .collect();
        // Blobs this save stops using. Undo may bring them back, so they aren't deleted here:
        // their grace period starts over (see `blobs::GC_GRACE`).
        let used = |blocks: &[NewBlock]| -> HashSet<BlobHash> {
            blocks
                .iter()
                .flat_map(|b| b.content.blob_refs())
                .map(|r| r.hash.clone())
                .collect()
        };
        let released: Vec<RecordId> = used(&current.blocks)
            .difference(&used(&wanted))
            .map(|hash| blobs::blob_rid(access.vault(), hash))
            .collect();

        let res = data
            .db
            .query(format!(
                "BEGIN TRANSACTION;
                 {GUARD}
                 FOR $b IN $creates {{
                     CREATE type::record('block', $b.id) CONTENT {{ vault: $vault, idea: $idea, content: $b.content }};
                 }};
                 FOR $b IN $updates {{
                     UPDATE type::record('block', $b.id) SET content = $b.content, updated_at = time::now();
                 }};
                 DELETE block WHERE idea = $idea AND record::id(id) IN $deletes;
                 UPDATE $released SET uploaded_at = time::now();
                 COMMIT TRANSACTION;"
            ))
            .bind(("idea", idea_rid(idea)))
            .bind(("vault", access.vault_rid()))
            .bind(("rev", current.rev))
            .bind(("layout", layout.clone()))
            .bind(("creates", creates))
            .bind(("updates", updates))
            .bind(("deletes", deletes))
            .bind(("released", released))
            .await?;
        guarded(res)
    })
    .await?;
    get(data, access, idea).await
}

#[cfg(test)]
mod tests {
    use super::plain_excerpt;

    #[test]
    fn excerpts_drop_markdown_syntax() {
        assert_eq!(
            plain_excerpt("# Riff\n\nA *riff* in **D minor**\n\n- try `slower`", 100).as_deref(),
            Some("Riff A riff in D minor try slower")
        );
        assert_eq!(plain_excerpt("   \n\n", 10), None);
        assert_eq!(plain_excerpt("abcdef", 3).as_deref(), Some("abc"));
    }
}
