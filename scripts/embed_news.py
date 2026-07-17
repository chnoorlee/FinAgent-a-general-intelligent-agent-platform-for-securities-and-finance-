import argparse
import json

from finagent.config import Settings
from finagent.db import Database
from finagent.vector_store import EmbeddingClient, PgVectorNewsStore


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--offset", type=int, default=0)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()
    settings = Settings.from_env()
    if not settings.embedding_base_url or not settings.pgvector_url:
        raise RuntimeError("EMBEDDING_BASE_URL and PGVECTOR_URL are required")
    db = Database(settings.db_url)
    client = EmbeddingClient(
        settings.embedding_base_url, settings.embedding_model, settings.embedding_api_key
    )
    store = PgVectorNewsStore(settings.pgvector_url, settings.embedding_dimension)
    store.initialize()
    total = int(db.scalar("SELECT COUNT(*) FROM news_document") or 0)
    stop = min(total, args.offset + args.limit) if args.limit else total
    written = 0
    for offset in range(args.offset, stop, args.batch_size):
        rows = db.query(
            """SELECT news_id,symbol,title,summary,publish_time,source FROM news_document
            ORDER BY news_id LIMIT ? OFFSET ?""",
            (min(args.batch_size, stop - offset), offset),
        )
        vectors = client.embed([f"{item['title']}\n{item['summary']}" for item in rows])
        for item, vector in zip(rows, vectors, strict=True):
            item["embedding"] = vector
        written += store.upsert(rows)
        print(json.dumps({"offset": offset, "written": written}, ensure_ascii=False))
    print(json.dumps({"total": total, "written": written, "completed": stop == total}))


if __name__ == "__main__":
    main()
