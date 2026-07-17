from __future__ import annotations

from datetime import date
from typing import Any

import httpx


class EmbeddingClient:
    def __init__(self, base_url: str, model: str, api_key: str | None = None):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key = api_key

    def embed(self, texts: list[str]) -> list[list[float]]:
        headers = {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        response = httpx.post(
            f"{self.base_url}/embeddings",
            headers=headers,
            json={"model": self.model, "input": texts},
            timeout=120,
        )
        response.raise_for_status()
        data = sorted(response.json()["data"], key=lambda item: item["index"])
        return [item["embedding"] for item in data]


class PgVectorNewsStore:
    def __init__(self, url: str, dimension: int):
        self.url = url
        self.dimension = dimension

    def _connect(self):
        import psycopg
        from pgvector.psycopg import register_vector

        connection = psycopg.connect(self.url)
        register_vector(connection)
        return connection

    def initialize(self) -> None:
        if not 1 <= self.dimension <= 8192:
            raise ValueError("invalid embedding dimension")
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute("CREATE EXTENSION IF NOT EXISTS vector")
            cursor.execute(
                f"""CREATE TABLE IF NOT EXISTS news_embedding (
                news_id TEXT PRIMARY KEY, symbol TEXT NOT NULL, publish_time TIMESTAMPTZ NOT NULL,
                title TEXT NOT NULL, source TEXT NOT NULL, embedding vector({self.dimension}) NOT NULL)"""
            )
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS idx_news_embedding_filter ON news_embedding(symbol,publish_time)"
            )

    def upsert(self, records: list[dict[str, Any]]) -> int:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.executemany(
                """INSERT INTO news_embedding(news_id,symbol,publish_time,title,source,embedding)
                VALUES (%s,%s,%s,%s,%s,%s)
                ON CONFLICT(news_id) DO UPDATE SET symbol=EXCLUDED.symbol,
                publish_time=EXCLUDED.publish_time,title=EXCLUDED.title,source=EXCLUDED.source,
                embedding=EXCLUDED.embedding""",
                [
                    (
                        item["news_id"],
                        item["symbol"],
                        item["publish_time"],
                        item["title"],
                        item["source"],
                        item["embedding"],
                    )
                    for item in records
                ],
            )
        return len(records)

    def search(
        self,
        symbol: str,
        start: date | str,
        end: date | str,
        vector: list[float],
        top_k: int,
    ) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                """SELECT news_id,title,publish_time,source,1-(embedding <=> %s) AS score
                FROM news_embedding WHERE symbol=%s AND publish_time>=%s AND publish_time<%s
                ORDER BY embedding <=> %s LIMIT %s""",
                (vector, symbol, str(start), str(end) + " 23:59:59", vector, top_k),
            )
            columns = [description.name for description in cursor.description]
            return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


class VectorNewsSearch:
    def __init__(self, embeddings: EmbeddingClient, store: PgVectorNewsStore):
        self.embeddings = embeddings
        self.store = store

    def search(
        self,
        symbol: str,
        start: date | str,
        end: date | str,
        query: str,
        top_k: int = 10,
    ) -> list[dict[str, Any]]:
        vector = self.embeddings.embed([query])[0]
        return self.store.search(symbol, start, end, vector, top_k)
