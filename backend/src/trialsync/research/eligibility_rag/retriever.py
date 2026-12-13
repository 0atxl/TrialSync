from __future__ import annotations

import math
import re
from collections import Counter

from langchain_core.documents import Document
from langchain_core.retrievers import BaseRetriever
from pydantic import ConfigDict, Field

TOKEN_PATTERN = re.compile(r"[a-z0-9]+")
RETRIEVER_VERSION = "r7-lexical-bm25-v3"
INDEX_VERSION = "r7-approved-criteria-v1"


def tokens(text: str) -> list[str]:
    return TOKEN_PATTERN.findall(text.casefold())


class LexicalCriteriaRetriever(BaseRetriever):
    """Deterministic local BM25 retriever using LangChain's retriever contract."""

    model_config = ConfigDict(arbitrary_types_allowed=True)
    documents: list[Document]
    k: int = Field(ge=1)

    def _get_relevant_documents(self, query: str, *, run_manager: object) -> list[Document]:
        del run_manager
        # Repeated patient fields must not multiply the importance of generic words.
        query_tokens = list(dict.fromkeys(tokens(query)))
        if not query_tokens or not self.documents:
            return []
        doc_tokens = [tokens(document.page_content) for document in self.documents]
        frequencies = Counter(token for values in doc_tokens for token in set(values))
        average_length = sum(map(len, doc_tokens)) / len(doc_tokens)
        scored: list[tuple[float, str, Document]] = []
        for document, values in zip(self.documents, doc_tokens, strict=True):
            counts = Counter(values)
            score = 0.0
            for token in query_tokens:
                frequency = counts[token]
                if not frequency:
                    continue
                inverse = math.log(
                    1 + (len(doc_tokens) - frequencies[token] + 0.5) / (frequencies[token] + 0.5)
                )
                denominator = frequency + 1.5 * (
                    1 - 0.75 + 0.75 * len(values) / max(average_length, 1)
                )
                score += inverse * frequency * 2.5 / denominator
            if score > 0:
                metadata = {**document.metadata, "retrieval_score": round(score, 8)}
                scored.append(
                    (
                        score,
                        str(metadata["criterion_id"]),
                        Document(page_content=document.page_content, metadata=metadata),
                    )
                )
        scored.sort(key=lambda item: (-item[0], item[1]))
        return [item[2] for item in scored[: self.k]]
