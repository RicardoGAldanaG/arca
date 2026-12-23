"""Motor de búsqueda híbrida (RAG sobre memoria histórica) e inteligencia de precios."""

from __future__ import annotations
import math
import re
import statistics
import unicodedata
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

from ingest import same_uom
from pricing import BASE_CURRENCY, convert

STOPWORDS = {
    "de", "del", "la", "las", "el", "los", "un", "una", "unos", "unas",
    "y", "o", "en", "con", "por", "para", "a", "al", "se", "su", "sus",
    "the", "of", "and", "or", "in", "for", "with", "to", "per",
}


def strip_accents(text: str) -> str:
    return "".join(
        ch for ch in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(ch)
    )


def normalize_text(text: str) -> str:
    clean = strip_accents(text).lower()
    clean = re.sub(r"[^a-z0-9\s]", " ", clean)
    return re.sub(r"\s+", " ", clean).strip()


def _light_stem(token: str) -> str:
    if len(token) > 4 and token.endswith("es"):
        return token[:-2]
    if len(token) > 3 and token.endswith("s"):
        return token[:-1]
    return token


def tokenize(text: str) -> List[str]:
    norm = normalize_text(text)
    if not norm:
        return []
    tokens = [_light_stem(t) for t in norm.split() if t not in STOPWORDS and len(t) > 1]
    return tokens


def char_trigrams(text: str) -> set[str]:
    norm = f" {normalize_text(text)} "
    if len(norm) < 3:
        return {norm} if norm.strip() else set()
    return {norm[i : i + 3] for i in range(len(norm) - 2)}


def _build_corpus_records(
    historical_items: List[Dict[str, Any]],
    budgets: List[Dict[str, Any]],
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []

    for h in historical_items:
        search_text = " ".join(
            filter(None, [h.get("code"), h.get("name"), h.get("description"), h.get("sectionTitle"), h.get("docTitle"), h.get("client")])
        )
        records.append(
            {
                "id": h["id"],
                "sourceKind": "historical",
                "sourceLabel": h.get("docFilename") or h.get("docTitle") or "Documento histórico",
                "docId": h.get("docId"),
                "date": (h.get("createdAt") or "")[:10],
                "code": h.get("code", ""),
                "name": h.get("name", ""),
                "description": h.get("description", ""),
                "uom": h.get("uom", "unidad"),
                "quantity": float(h.get("quantity") or 1),
                "unitCost": float(h.get("unitCost") or 0),
                "unitPrice": float(h.get("netUnitPrice") if h.get("netUnitPrice") is not None else (h.get("unitPrice") or 0)),
                "currency": h.get("currency", "USD"),
                "components": h.get("components") or [],
                "tokens": tokenize(search_text),
                "trigrams": char_trigrams(h.get("name", "")),
            }
        )

    for b in budgets:
        cur = b.get("currency", "USD")
        date = b.get("issueDate") or (b.get("updatedAt") or "")[:10]
        for sec in b.get("sections", []):
            for it in sec.get("items", []):
                comp = it.get("computed") or {}
                u_price = float(comp.get("netUnitPrice") if comp.get("netUnitPrice") is not None else (comp.get("unitPrice") or it.get("simpleUnitCost") or 0))
                # Costo directo, como en plantillas y catálogo: los indirectos los pone el presupuesto que lo reutiliza.
                u_cost = float(comp.get("directUnitCost") or comp.get("totalUnitCost") or it.get("simpleUnitCost") or 0)
                search_text = " ".join(
                    filter(None, [it.get("code"), it.get("name"), it.get("description"), sec.get("title"), b.get("title"), b.get("clientCompany")])
                )
                records.append(
                    {
                        "id": f"bdg::{b['id']}::{it['id']}",
                        "sourceKind": "budget",
                        "sourceLabel": f"{b.get('code', '')} · {b.get('title', '')}",
                        "docId": b["id"],
                        "date": date,
                        "code": it.get("code", ""),
                        "name": it.get("name", ""),
                        "description": it.get("description", ""),
                        "uom": it.get("uom", "unidad"),
                        "quantity": float(it.get("quantity") or 1),
                        "unitCost": u_cost,
                        "unitPrice": u_price,
                        "currency": cur,
                        "components": it.get("components") or [],
                        "tokens": tokenize(search_text),
                        "trigrams": char_trigrams(it.get("name", "")),
                    }
                )

    for tpl in templates:
        direct_cost = sum(
            float(c.get("quantity") or 0) * (1 + float(c.get("wastePct") or 0) / 100.0) * float(c.get("unitCost") or 0)
            for c in tpl.get("components", [])
        )
        search_text = " ".join(filter(None, [tpl.get("code"), tpl.get("name"), tpl.get("description"), tpl.get("domain")]))
        records.append(
            {
                "id": f"tpl::{tpl['id']}",
                "sourceKind": "template",
                "sourceLabel": f"Plantilla APU · {tpl.get('code', '')}",
                "docId": tpl["id"],
                "date": (tpl.get("updatedAt") or "")[:10],
                "code": tpl.get("code", ""),
                "name": tpl.get("name", ""),
                "description": tpl.get("description", ""),
                "uom": tpl.get("uom", "unidad"),
                "quantity": 1.0,
                "unitCost": round(direct_cost, 4),
                "unitPrice": round(direct_cost, 4),
                "currency": tpl.get("currency") or "USD",
                "components": tpl.get("components") or [],
                "tokens": tokenize(search_text),
                "trigrams": char_trigrams(tpl.get("name", "")),
            }
        )

    for res in catalog:
        search_text = " ".join(filter(None, [res.get("code"), res.get("name"), res.get("supplier"), res.get("notes")]))
        records.append(
            {
                "id": f"cat::{res['id']}",
                "sourceKind": "catalog",
                "sourceLabel": f"Catálogo · {res.get('supplier') or res.get('category', '')}",
                "docId": res["id"],
                "date": (res.get("updatedAt") or "")[:10],
                "code": res.get("code", ""),
                "name": res.get("name", ""),
                "description": res.get("notes", ""),
                "uom": res.get("uom", "unidad"),
                "quantity": 1.0,
                "unitCost": float(res.get("unitCost") or 0),
                "unitPrice": float(res.get("unitCost") or 0),
                "currency": res.get("currency") or "USD",
                "components": [],
                "tokens": tokenize(search_text),
                "trigrams": char_trigrams(res.get("name", "")),
            }
        )

    return records


def search_memory(
    query: str,
    historical_items: List[Dict[str, Any]],
    budgets: List[Dict[str, Any]],
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
    limit: int = 20,
    uom_filter: str = "",
    currency: str = BASE_CURRENCY,
    rates: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Lo que hay en la Memoria parecido a la búsqueda, y el rango de sus precios en la moneda que se pide."""
    records = _build_corpus_records(historical_items, budgets, templates, catalog)
    q_norm = normalize_text(query)

    if not q_norm:
        recent = records[:limit]
        for r in recent:
            r.pop("tokens", None)
            r.pop("trigrams", None)
            r["score"] = 1.0
        return {"results": recent, "priceStats": None, "corpusSize": len(records)}

    top = _rank(records, _corpus_stats(records), query, uom_filter)[:limit]

    return {
        "results": top,
        "priceStats": _price_stats(top, uom_filter, currency, rates or {}),
        "corpusSize": len(records),
    }


def _price_stats(
    found: List[Dict[str, Any]], uom: str, currency: str, rates: Dict[str, Any]
) -> Optional[Dict[str, Any]]:
    """Rango de precios de lo encontrado. Solo junta lo comparable: un precio por m2 no se promedia con uno por pieza,
    ni pesos con dólares, ni una partida completa con el material suelto del catálogo."""
    priced = [r for r in found if r["unitPrice"] > 0]
    if not priced:
        return None
    wanted = uom if uom and any(same_uom(r["uom"], uom) for r in priced) else priced[0]["uom"]
    same = [r for r in priced if same_uom(r["uom"], wanted)]
    same = [r for r in same if r["sourceKind"] != "catalog"] or same
    prices = [convert(r["unitPrice"], r["currency"], currency, rates) for r in same]
    known = [p for p in prices if p is not None]
    return {
        "count": len(known),
        "uom": wanted,
        "currency": currency,
        "withoutRate": sorted({r["currency"] for r, p in zip(same, prices) if p is None}),
        **({
            "min": round(min(known), 2),
            "avg": round(statistics.mean(known), 2),
            "median": round(statistics.median(known), 2),
            "max": round(max(known), 2),
        } if known else {"min": 0, "avg": 0, "median": 0, "max": 0}),
    }


def search_many(
    queries: List[Tuple[str, str]],
    historical_items: List[Dict[str, Any]],
    budgets: List[Dict[str, Any]],
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
    limit: int = 3,
) -> List[List[Dict[str, Any]]]:
    """Busca varias (consulta, unidad) armando el corpus una sola vez. Devuelve una lista de resultados por consulta."""
    records = _build_corpus_records(historical_items, budgets, templates, catalog)
    stats = _corpus_stats(records)
    out: List[List[Dict[str, Any]]] = []
    for query, uom in queries:
        out.append(_rank(records, stats, query, uom)[:limit] if normalize_text(query) else [])
    return out


def _corpus_stats(records: List[Dict[str, Any]]) -> Tuple[int, Counter, float]:
    n_docs = max(1, len(records))
    df: Counter[str] = Counter()
    for rec in records:
        df.update(set(rec["tokens"]))
    avg_len = sum(len(rec["tokens"]) for rec in records) / n_docs if records else 1.0
    return n_docs, df, avg_len


def _rank(
    records: List[Dict[str, Any]], stats: Tuple[int, Counter, float], query: str, uom_filter: str = ""
) -> List[Dict[str, Any]]:
    """BM25 + similitud de trigramas + bonos; devuelve los registros que coinciden, del mejor al peor."""
    n_docs, df, avg_len = stats
    q_tokens = tokenize(query)
    q_trigrams = char_trigrams(query)
    q_norm = normalize_text(query)
    k1 = 1.5
    b = 0.75

    scored: List[Dict[str, Any]] = []
    for rec in records:
        doc_tokens = rec["tokens"]
        tf = Counter(doc_tokens)
        bm25 = 0.0
        dl = len(doc_tokens) or 1
        for qt in q_tokens:
            if qt not in tf:
                continue
            freq = tf[qt]
            idf = math.log(1.0 + (n_docs - df[qt] + 0.5) / (df[qt] + 0.5))
            bm25 += idf * (freq * (k1 + 1.0)) / (freq + k1 * (1.0 - b + b * dl / avg_len))

        # Similitud de trigramas (Jaccard)
        d_tri = rec["trigrams"]
        union_len = len(q_trigrams | d_tri)
        tri_score = (len(q_trigrams & d_tri) / union_len) if union_len > 0 else 0.0

        # Bono por coincidencia exacta de subcadena o código
        name_norm = normalize_text(rec["name"])
        code_norm = normalize_text(rec["code"])
        exact_boost = 0.0
        if q_norm in name_norm:
            exact_boost += 1.2
        if code_norm and q_norm == code_norm:
            exact_boost += 1.5
        if uom_filter and rec["uom"].lower() == uom_filter.lower():
            exact_boost += 0.25

        score = bm25 + 2.5 * tri_score + exact_boost
        if bm25 > 0 or tri_score >= 0.16 or exact_boost >= 1.0:
            item_out = {k: v for k, v in rec.items() if k not in ("tokens", "trigrams")}
            item_out["score"] = round(score, 3)
            scored.append(item_out)

    scored.sort(key=lambda r: r["score"], reverse=True)
    return scored
