//! Optional labelled test against the files actually indexed by the smoke run.
//! The manifest is a separate input. Never use caption text as an image filename.
use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use sevqo_engine::infer::Client;
use sevqo_engine::search::Searcher;
use sevqo_engine::{EmbedItem, Filters, Kind, SearchRequest};

#[derive(Deserialize)]
struct Manifest {
    captions: BTreeMap<String, Vec<String>>,
}

pub fn evaluate(path: &Path, client: &Client, searcher: &Searcher) -> Result<String, String> {
    let raw = std::fs::read(path).map_err(|e| e.to_string())?;
    let manifest: Manifest = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    let mut queries = Vec::new();
    for (id, captions) in manifest.captions {
        let file = format!("{id}.jpg");
        if captions.is_empty() {
            return Err(format!("no captions for {file}"));
        }
        for text in captions {
            queries.push((file.clone(), text));
        }
    }
    if queries.is_empty() {
        return Err("no labelled queries".into());
    }
    let mut top = [0; 3];
    for batch in queries.chunks(16) {
        let items = batch
            .iter()
            .enumerate()
            .map(|(i, (_, text))| EmbedItem::Text {
                key: i.to_string(),
                text: text.clone(),
                title: None,
                role: "query".into(),
            })
            .collect::<Vec<_>>();
        let embedded = client
            .embed(&items, 4, Duration::from_secs(120))
            .map_err(|e| e.to_string())?;
        for (i, (expected, text)) in batch.iter().enumerate() {
            let vector = embedded.vectors.get(&i.to_string()).ok_or_else(|| {
                format!(
                    "missing caption embedding for {expected}: {:?}",
                    embedded.errors
                )
            })?;
            let req = SearchRequest {
                query: text.clone(),
                limit: 10,
                semantic: true,
                filters: Filters {
                    kinds: vec![Kind::Image],
                    ..Default::default()
                },
            };
            let result = searcher
                .run(&req, Some(vector))
                .map_err(|e| e.to_string())?;
            if !result.semantic_active || result.hits.iter().any(|h| h.kind != Kind::Image) {
                return Err("image filter or semantic channel inactive".into());
            }
            if let Some(rank) = result.hits.iter().position(|h| &h.name == expected) {
                for (count, k) in top.iter_mut().zip([1, 5, 10]) {
                    *count += usize::from(rank < k);
                }
            }
        }
    }
    let n = queries.len();
    let report = format!(
        "n={n} R@1={}/{} R@5={}/{} R@10={}/{}",
        top[0], n, top[1], n, top[2], n
    );
    if top[0] == 0 {
        return Err(report);
    }
    Ok(report)
}
