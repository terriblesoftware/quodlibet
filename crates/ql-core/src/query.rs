//! The boolean query language: words, tags, quoted text and properties.
//!
//! ```text
//! query    := or? EOF
//! or       := and ( "|" and )*
//! and      := unary ( "&"? unary )*      -- juxtaposition means AND: `melody minor`
//! unary    := "!" unary | primary
//! primary  := WORD | TAG | TEXT | PROPERTY | "(" or ")"
//! WORD     := any characters but white space and `&` `|` `(` `)` `"`, not starting with `!`
//! TAG      := "#" tag name
//! TEXT     := '"' any character but '"' ( '"' | EOF )
//! PROPERTY := "has:" ( "text" | "image" | "audio" | "video" | "file" ) | "is:untagged"
//! ```
//!
//! Precedence: `!` binds tightest, then `&`, then `|`. Examples:
//! `melody & !#done`, `drums loop | (bass !wip)`, `#melody "slow intro"`.
//!
//! A word looks everywhere: it matches ideas having it in their text or in one of their tags
//! (also as a part: `mel` finds `melody`). `#melody` matches exactly that tag, and never text.
//! A quoted text matches ideas containing it, and never tags. The closing quote may be missing at the end of
//! the query, so searching while typing works from the first character.
//!
//! Words starting with `has:` or `is:` are always properties: a misspelled one is an error
//! instead of a word that no idea has.
//!
//! Error spans are reported in UTF-16 code units so that the web UI can underline the
//! offending range with plain JS string indices.

use serde::Serialize;

use crate::block::BlockKind;
use crate::tag::{TagName, TagNameError};

/// A parsed query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Expr {
    /// The idea contains this in its text or in a tag (never empty; matching ignores case).
    Word(String),
    /// The idea has exactly this tag.
    Tag(TagName),
    /// The idea contains this text (never empty; matching ignores case).
    Text(String),
    /// The idea contains a block of this kind.
    Has(BlockKind),
    /// The idea has no tags.
    Untagged,
    /// Matches everything: an empty quoted text or a lone `#`, as typed on the way to more.
    Any,
    Not(Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
}

/// A half-open range `[start, end)` in UTF-16 code units.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct Span {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum QueryErrorKind {
    #[error("expected a word, a #tag, a \"text\", `!` or `(`")]
    ExpectedOperand,
    #[error("unexpected `)`")]
    UnmatchedClose,
    #[error("unclosed `(`")]
    UnclosedParen,
    #[error("invalid tag: {0}")]
    InvalidTag(TagNameError),
    #[error(
        "unknown filter `{0}`: use has:text, has:image, has:audio, has:video, has:file or is:untagged"
    )]
    UnknownProperty(String),
    #[error("query is too deeply nested")]
    TooDeep,
    #[error("query is too long")]
    TooLong,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{kind}")]
pub struct QueryError {
    pub kind: QueryErrorKind,
    pub span: Span,
}

pub const MAX_QUERY_LEN: usize = 1024;
const MAX_DEPTH: u32 = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Tok {
    /// A word, `#tag` or property.
    Word(String),
    Text(String),
    And,
    Or,
    Not,
    LParen,
    RParen,
}

#[derive(Debug, Clone)]
struct Token {
    tok: Tok,
    span: Span,
}

fn lex(input: &str) -> Result<Vec<Token>, QueryError> {
    let mut out = Vec::new();
    let mut chars = input.chars().peekable();
    let mut pos: u32 = 0; // utf-16 offset
    while let Some(c) = chars.next() {
        let start = pos;
        pos += c.len_utf16() as u32;
        let single = |tok| Token {
            tok,
            span: Span {
                start,
                end: start + 1,
            },
        };
        match c {
            c if c.is_whitespace() => {}
            '&' => out.push(single(Tok::And)),
            '|' => out.push(single(Tok::Or)),
            '!' => out.push(single(Tok::Not)),
            '(' => out.push(single(Tok::LParen)),
            ')' => out.push(single(Tok::RParen)),
            '"' => {
                let mut s = String::new();
                for n in chars.by_ref() {
                    pos += n.len_utf16() as u32;
                    if n == '"' {
                        break;
                    }
                    s.push(n);
                }
                out.push(Token {
                    tok: Tok::Text(s),
                    span: Span { start, end: pos },
                });
            }
            c => {
                let mut s = String::from(c);
                // (An `!` only means "not" in front of a word: `wow!` is a word.)
                while let Some(&n) = chars.peek() {
                    if n.is_whitespace() || matches!(n, '&' | '|' | '(' | ')' | '"') {
                        break;
                    }
                    s.push(n);
                    pos += n.len_utf16() as u32;
                    chars.next();
                }
                out.push(Token {
                    tok: Tok::Word(s),
                    span: Span { start, end: pos },
                });
            }
        }
    }
    Ok(out)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    end: u32,
    depth: u32,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn eof_span(&self) -> Span {
        Span {
            start: self.end,
            end: self.end,
        }
    }

    fn enter(&mut self, span: Span) -> Result<(), QueryError> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(QueryError {
                kind: QueryErrorKind::TooDeep,
                span,
            });
        }
        Ok(())
    }

    fn or(&mut self) -> Result<Expr, QueryError> {
        let mut lhs = self.and()?;
        while matches!(self.peek(), Some(Token { tok: Tok::Or, .. })) {
            self.pos += 1;
            let rhs = self.and()?;
            lhs = Expr::Or(Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn and(&mut self) -> Result<Expr, QueryError> {
        let mut lhs = self.unary()?;
        loop {
            match self.peek().map(|t| &t.tok) {
                Some(Tok::And) => {
                    self.pos += 1;
                }
                // Juxtaposition: another operand directly follows.
                Some(Tok::Word(_) | Tok::Text(_) | Tok::Not | Tok::LParen) => {}
                _ => break,
            }
            let rhs = self.unary()?;
            lhs = Expr::And(Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn unary(&mut self) -> Result<Expr, QueryError> {
        let Some(token) = self.peek().cloned() else {
            return Err(QueryError {
                kind: QueryErrorKind::ExpectedOperand,
                span: self.eof_span(),
            });
        };
        match token.tok {
            Tok::Not => {
                self.pos += 1;
                self.enter(token.span)?;
                let inner = self.unary()?;
                self.depth -= 1;
                Ok(Expr::Not(Box::new(inner)))
            }
            Tok::Word(raw) => {
                self.pos += 1;
                word(&raw).map_err(|kind| QueryError {
                    kind,
                    span: token.span,
                })
            }
            Tok::Text(text) => {
                self.pos += 1;
                Ok(if text.trim().is_empty() {
                    Expr::Any
                } else {
                    Expr::Text(text)
                })
            }
            Tok::LParen => {
                self.pos += 1;
                self.enter(token.span)?;
                let inner = self.or()?;
                self.depth -= 1;
                match self.peek() {
                    Some(Token {
                        tok: Tok::RParen, ..
                    }) => {
                        self.pos += 1;
                        Ok(inner)
                    }
                    _ => Err(QueryError {
                        kind: QueryErrorKind::UnclosedParen,
                        span: token.span,
                    }),
                }
            }
            Tok::RParen => Err(QueryError {
                kind: QueryErrorKind::UnmatchedClose,
                span: token.span,
            }),
            Tok::And | Tok::Or => Err(QueryError {
                kind: QueryErrorKind::ExpectedOperand,
                span: token.span,
            }),
        }
    }
}

/// A word, `#tag` or property.
fn word(raw: &str) -> Result<Expr, QueryErrorKind> {
    if let Some(tag) = raw.strip_prefix('#') {
        return match TagName::new(tag) {
            Ok(name) => Ok(Expr::Tag(name)),
            Err(TagNameError::Empty) => Ok(Expr::Any),
            Err(e) => Err(QueryErrorKind::InvalidTag(e)),
        };
    }
    let word = raw.to_lowercase();
    if let Some(kind) = word.strip_prefix("has:") {
        let kind = BlockKind::ALL.into_iter().find(|b| b.as_str() == kind);
        return kind
            .map(Expr::Has)
            .ok_or(QueryErrorKind::UnknownProperty(word));
    }
    if word.starts_with("is:") {
        return if word == "is:untagged" {
            Ok(Expr::Untagged)
        } else {
            Err(QueryErrorKind::UnknownProperty(word))
        };
    }
    Ok(Expr::Word(word))
}

/// Parses a query. An empty (or whitespace-only) query yields `Ok(None)`: match everything.
pub fn parse(input: &str) -> Result<Option<Expr>, QueryError> {
    let end = input.encode_utf16().count() as u32;
    if input.len() > MAX_QUERY_LEN {
        return Err(QueryError {
            kind: QueryErrorKind::TooLong,
            span: Span { start: 0, end },
        });
    }
    let tokens = lex(input)?;
    if tokens.is_empty() {
        return Ok(None);
    }
    let mut p = Parser {
        tokens,
        pos: 0,
        end,
        depth: 0,
    };
    let expr = p.or()?;
    match p.peek() {
        None => Ok(Some(expr)),
        Some(Token {
            tok: Tok::RParen,
            span,
        }) => Err(QueryError {
            kind: QueryErrorKind::UnmatchedClose,
            span: *span,
        }),
        Some(t) => Err(QueryError {
            kind: QueryErrorKind::ExpectedOperand,
            span: t.span,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> Expr {
        Expr::Word(s.into())
    }
    fn tag(s: &str) -> Expr {
        Expr::Tag(TagName::new(s).unwrap())
    }
    fn not(e: Expr) -> Expr {
        Expr::Not(Box::new(e))
    }
    fn and(a: Expr, b: Expr) -> Expr {
        Expr::And(Box::new(a), Box::new(b))
    }
    fn or(a: Expr, b: Expr) -> Expr {
        Expr::Or(Box::new(a), Box::new(b))
    }

    #[test]
    fn empty_matches_all() {
        assert_eq!(parse("").unwrap(), None);
        assert_eq!(parse("   ").unwrap(), None);
    }

    #[test]
    fn precedence() {
        assert_eq!(
            parse("a | b & !c").unwrap().unwrap(),
            or(t("a"), and(t("b"), not(t("c"))))
        );
        assert_eq!(
            parse("(a | b) c").unwrap().unwrap(),
            and(or(t("a"), t("b")), t("c"))
        );
        assert_eq!(
            parse("a b c").unwrap().unwrap(),
            and(and(t("a"), t("b")), t("c"))
        );
        assert_eq!(parse("!!a").unwrap().unwrap(), not(not(t("a"))));
        assert_eq!(parse("Melody").unwrap().unwrap(), t("melody"));
    }

    #[test]
    fn errors_have_spans() {
        let e = parse("a & ").unwrap_err();
        assert_eq!(e.kind, QueryErrorKind::ExpectedOperand);
        assert_eq!(e.span, Span { start: 4, end: 4 });

        let e = parse("(a | b").unwrap_err();
        assert_eq!(e.kind, QueryErrorKind::UnclosedParen);
        assert_eq!(e.span, Span { start: 0, end: 1 });

        let e = parse("a )").unwrap_err();
        assert_eq!(e.kind, QueryErrorKind::UnmatchedClose);
        assert_eq!(e.span, Span { start: 2, end: 3 });

        let e = parse("a #b? c").unwrap_err();
        assert_eq!(
            e.kind,
            QueryErrorKind::InvalidTag(TagNameError::InvalidChar('?'))
        );
        assert_eq!(e.span, Span { start: 2, end: 5 });

        let e = parse("| a").unwrap_err();
        assert_eq!(e.kind, QueryErrorKind::ExpectedOperand);
    }

    #[test]
    fn spans_are_utf16() {
        // 'å' is one UTF-16 unit but two UTF-8 bytes.
        let e = parse("å &").unwrap_err();
        assert_eq!(e.span, Span { start: 3, end: 3 });
    }

    #[test]
    fn depth_limit() {
        let q = "(".repeat(100) + "a" + &")".repeat(100);
        assert_eq!(parse(&q).unwrap_err().kind, QueryErrorKind::TooDeep);
        let q = "!".repeat(100) + "a";
        assert_eq!(parse(&q).unwrap_err().kind, QueryErrorKind::TooDeep);
    }

    #[test]
    fn properties() {
        assert_eq!(
            parse("has:audio !HAS:Video | is:untagged")
                .unwrap()
                .unwrap(),
            or(
                and(
                    Expr::Has(BlockKind::Audio),
                    not(Expr::Has(BlockKind::Video))
                ),
                Expr::Untagged
            )
        );
        for kind in BlockKind::ALL {
            let q = format!("has:{}", kind.as_str());
            assert_eq!(parse(&q).unwrap().unwrap(), Expr::Has(kind));
        }
        // Other words with a colon, or like the prefixes, are just words.
        assert_eq!(
            parse("key:c has").unwrap().unwrap(),
            and(t("key:c"), t("has"))
        );
        for q in ["a has:adio", "a has:", "a is:done"] {
            let e = parse(q).unwrap_err();
            assert_eq!(e.kind, QueryErrorKind::UnknownProperty(q[2..].into()));
            assert_eq!(e.span.start, 2);
        }
    }

    #[test]
    fn quoted_text() {
        let text = |s: &str| Expr::Text(s.into());
        assert_eq!(
            parse(r#"a "Slow & (intro)" | "b""#).unwrap().unwrap(),
            or(and(t("a"), text("Slow & (intro)")), text("b"))
        );
        // Unterminated: the rest of the query. Empty: matches everything.
        assert_eq!(
            parse(r#"!"slow in"#).unwrap().unwrap(),
            not(text("slow in"))
        );
        assert_eq!(parse(r#"a ""#).unwrap().unwrap(), and(t("a"), Expr::Any));
        // Spans after a text are still right.
        let e = parse(r#""å" )"#).unwrap_err();
        assert_eq!(e.span, Span { start: 4, end: 5 });
    }

    #[test]
    fn words_and_tags() {
        assert_eq!(
            parse("Mel #Melody !#done").unwrap().unwrap(),
            and(and(t("mel"), tag("melody")), not(tag("done")))
        );
        // On the way to typing a tag.
        assert_eq!(parse("a #").unwrap().unwrap(), and(t("a"), Expr::Any));
        // Words are not limited to what tags can hold.
        assert_eq!(
            parse("don't wow! c#|🎵").unwrap().unwrap(),
            or(and(and(t("don't"), t("wow!")), t("c#")), t("🎵"))
        );
        // Tags end where words do.
        assert_eq!(
            parse("(#a|#b)#c").unwrap().unwrap(),
            and(or(tag("a"), tag("b")), tag("c"))
        );
    }
}
