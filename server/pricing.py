"""Deterministic Unit Price Analysis (UPA) and budget calculation engine."""

from __future__ import annotations
import math
import sys
from typing import Any, Dict, List, Optional

#: Los tipos de cambio se capturan en esta moneda: cuántos pesos vale una unidad de cada una de las otras.
BASE_CURRENCY = "MXN"


def round_money(value: float, decimals: int = 4) -> float:
    """Redondeo "mitad hacia arriba", idéntico a roundMoney() de src/lib/pricing.ts.

    No usar round() de Python: redondea al par (10126.125 -> 10126.12) y la pantalla
    mostraría 10126.13, así que el Excel no cuadraría con la UI. test_parity.py lo verifica.
    """
    factor = 10 ** decimals
    return math.floor((float(value or 0.0) + sys.float_info.epsilon) * factor + 0.5) / factor


def convert(value: float, source: str, target: str, rates: Dict[str, Any]) -> Optional[float]:
    """Pasa un importe de una moneda a otra con los tipos de cambio capturados.

    None si falta alguno: nunca se supone 1 a 1."""
    if source == target:
        return value
    pesos = {BASE_CURRENCY: 1.0, **{code: float(r["rate"]) for code, r in rates.items()}}
    return value * pesos[source] / pesos[target] if source in pesos and target in pesos else None


def convert_cost(value: float, source: str, target: str, rates: Dict[str, Any]) -> Optional[float]:
    """Costo listo para guardarse en un presupuesto: a centavos, o con 4 decimales si es menor que 10, para que un
    tornillo de $0.85 no quede en USD 0.05. Idéntico a convertCost() de src/lib/currency.ts."""
    converted = convert(value, source, target, rates)
    if converted is None or source == target:
        return converted
    return round_money(converted, 2 if converted >= 10 else 4)


def compute_component(component: Dict[str, Any]) -> Dict[str, Any]:
    qty = float(component.get("quantity", 0) or 0)
    waste_pct = float(component.get("wastePct", 0) or 0)
    unit_cost = float(component.get("unitCost", 0) or 0)
    effective_qty = qty * (1.0 + waste_pct / 100.0)
    total_cost = effective_qty * unit_cost
    return {
        **component,
        "quantity": qty,
        "wastePct": waste_pct,
        "unitCost": unit_cost,
        "effectiveQty": round_money(effective_qty, 6),
        "totalCost": round_money(total_cost, 4),
    }


def compute_line_item(item: Dict[str, Any], budget_settings: Dict[str, Any]) -> Dict[str, Any]:
    components = [compute_component(c) for c in item.get("components", [])]
    item_type = item.get("itemType", "upa")
    qty = float(item.get("quantity", 0) or 0)

    cat_totals = {
        "material": 0.0,
        "labor": 0.0,
        "equipment": 0.0,
        "subcontract": 0.0,
    }
    for comp in components:
        cat = comp.get("category", "material")
        if cat not in cat_totals:
            cat = "material"
        cat_totals[cat] += comp["totalCost"]

    if item_type == "simple":
        direct_unit_cost = float(item.get("simpleUnitCost", 0) or 0)
    else:
        direct_unit_cost = sum(cat_totals.values())

    use_override = bool(item.get("overrideRates", False))
    overhead_pct = float(
        item.get("overheadPct") if use_override and item.get("overheadPct") is not None else budget_settings.get("overheadPct", 0)
    )
    contingency_pct = float(
        item.get("contingencyPct") if use_override and item.get("contingencyPct") is not None else budget_settings.get("contingencyPct", 0)
    )
    profit_pct = float(
        item.get("profitPct") if use_override and item.get("profitPct") is not None else budget_settings.get("profitPct", 0)
    )
    pricing_mode = (
        item.get("pricingMode") if use_override and item.get("pricingMode") else budget_settings.get("pricingMode", "markup")
    )

    overhead_amount = direct_unit_cost * (overhead_pct / 100.0)
    subtotal_after_overhead = direct_unit_cost + overhead_amount
    contingency_amount = subtotal_after_overhead * (contingency_pct / 100.0)
    total_unit_cost = subtotal_after_overhead + contingency_amount

    if pricing_mode == "margin":
        capped_margin = min(max(profit_pct, 0.0), 99.9)
        unit_price = total_unit_cost / (1.0 - capped_margin / 100.0) if capped_margin < 100.0 else total_unit_cost
        profit_amount = unit_price - total_unit_cost
    else:
        profit_amount = total_unit_cost * (profit_pct / 100.0)
        unit_price = total_unit_cost + profit_amount

    effective_margin_pct = (profit_amount / unit_price * 100.0) if unit_price > 0 else 0.0
    effective_markup_pct = (profit_amount / total_unit_cost * 100.0) if total_unit_cost > 0 else 0.0

    line_direct_total = direct_unit_cost * qty
    line_overhead_total = overhead_amount * qty
    line_contingency_total = contingency_amount * qty
    line_cost_total = total_unit_cost * qty
    line_profit_total = profit_amount * qty
    line_subtotal = unit_price * qty

    return {
        **item,
        "quantity": qty,
        "components": components,
        "computed": {
            "directMaterials": round_money(cat_totals["material"]),
            "directLabor": round_money(cat_totals["labor"]),
            "directEquipment": round_money(cat_totals["equipment"]),
            "directSubcontract": round_money(cat_totals["subcontract"]),
            "directUnitCost": round_money(direct_unit_cost),
            "overheadPct": overhead_pct,
            "overheadAmount": round_money(overhead_amount),
            "contingencyPct": contingency_pct,
            "contingencyAmount": round_money(contingency_amount),
            "totalUnitCost": round_money(total_unit_cost),
            "profitPct": profit_pct,
            "pricingMode": pricing_mode,
            "profitAmount": round_money(profit_amount),
            "unitPrice": round_money(unit_price),
            "effectiveMarginPct": round_money(effective_margin_pct, 2),
            "effectiveMarkupPct": round_money(effective_markup_pct, 2),
            "lineDirectTotal": round_money(line_direct_total),
            "lineOverheadTotal": round_money(line_overhead_total),
            "lineContingencyTotal": round_money(line_contingency_total),
            "lineCostTotal": round_money(line_cost_total),
            "lineProfitTotal": round_money(line_profit_total),
            "lineSubtotal": round_money(line_subtotal),
        },
    }


def compute_budget(budget: Dict[str, Any]) -> Dict[str, Any]:
    settings = {
        "overheadPct": float(budget.get("overheadPct", 0) or 0),
        "contingencyPct": float(budget.get("contingencyPct", 0) or 0),
        "profitPct": float(budget.get("profitPct", 0) or 0),
        "pricingMode": budget.get("pricingMode", "markup"),
    }

    computed_sections: List[Dict[str, Any]] = []
    totals = {
        "directMaterials": 0.0,
        "directLabor": 0.0,
        "directEquipment": 0.0,
        "directSubcontract": 0.0,
        "directCostTotal": 0.0,
        "overheadTotal": 0.0,
        "contingencyTotal": 0.0,
        "breakEvenCostTotal": 0.0,
        "profitTotal": 0.0,
        "subtotalBeforeDiscount": 0.0,
        "itemCount": 0,
    }

    for section in budget.get("sections", []):
        computed_items = [compute_line_item(it, settings) for it in section.get("items", [])]
        sec_subtotal = sum(it["computed"]["lineSubtotal"] for it in computed_items)
        sec_cost = sum(it["computed"]["lineCostTotal"] for it in computed_items)
        sec_direct = sum(it["computed"]["lineDirectTotal"] for it in computed_items)
        sec_profit = sum(it["computed"]["lineProfitTotal"] for it in computed_items)

        for it in computed_items:
            c = it["computed"]
            q = it["quantity"]
            if it.get("itemType", "upa") == "upa":
                totals["directMaterials"] += c["directMaterials"] * q
                totals["directLabor"] += c["directLabor"] * q
                totals["directEquipment"] += c["directEquipment"] * q
                totals["directSubcontract"] += c["directSubcontract"] * q
            totals["directCostTotal"] += c["lineDirectTotal"]
            totals["overheadTotal"] += c["lineOverheadTotal"]
            totals["contingencyTotal"] += c["lineContingencyTotal"]
            totals["breakEvenCostTotal"] += c["lineCostTotal"]
            totals["profitTotal"] += c["lineProfitTotal"]
            totals["subtotalBeforeDiscount"] += c["lineSubtotal"]
            totals["itemCount"] += 1

        computed_sections.append(
            {
                **section,
                "items": computed_items,
                "computed": {
                    "directTotal": round_money(sec_direct),
                    "costTotal": round_money(sec_cost),
                    "profitTotal": round_money(sec_profit),
                    "subtotal": round_money(sec_subtotal),
                },
            }
        )

    subtotal_before_discount = totals["subtotalBeforeDiscount"]
    discount_type = budget.get("discountType", "none")
    discount_value = float(budget.get("discountValue", 0) or 0)
    # Precio unitario neto por partida (precio de lista menos el descuento %), como en la hoja
    # de referencia. Si hay redondeo (1 = al peso, 10 = a decenas...), el descuento total pasa a
    # ser la diferencia entre el subtotal de lista y la suma de importes netos redondeados.
    price_rounding = float(budget.get("priceRounding", 0) or 0)
    net_line_sum = 0.0
    if discount_type == "percent":
        disc_factor = 1.0 - min(max(discount_value, 0.0), 100.0) / 100.0
        for sec in computed_sections:
            for it in sec["items"]:
                c = it["computed"]
                net_unit = c["unitPrice"] * disc_factor
                if price_rounding > 0:
                    net_unit = math.floor(net_unit / price_rounding + 0.5) * price_rounding
                line_net = net_unit * it["quantity"]
                net_line_sum += line_net
                c["netUnitPrice"] = round_money(net_unit)
                c["lineNetSubtotal"] = round_money(line_net)

    if discount_type == "percent" and price_rounding > 0:
        discount_amount = max(0.0, subtotal_before_discount - net_line_sum)
    elif discount_type == "percent":
        discount_amount = subtotal_before_discount * (min(max(discount_value, 0.0), 100.0) / 100.0)
    elif discount_type == "fixed":
        discount_amount = min(max(discount_value, 0.0), subtotal_before_discount)
    else:
        discount_amount = 0.0

    net_subtotal = max(0.0, subtotal_before_discount - discount_amount)
    tax_rate = float(budget.get("taxRate", 0) or 0)
    tax_included = bool(budget.get("taxIncluded", False))

    if tax_included and tax_rate > 0:
        taxable_base = net_subtotal / (1.0 + tax_rate / 100.0)
        tax_amount = net_subtotal - taxable_base
        grand_total = net_subtotal
    else:
        taxable_base = net_subtotal
        tax_amount = taxable_base * (tax_rate / 100.0)
        grand_total = taxable_base + tax_amount

    # Con impuestos incluidos, esa parte del precio se entera al fisco: no es utilidad.
    net_profit = taxable_base - totals["breakEvenCostTotal"]
    gross_margin_pct = (net_profit / taxable_base * 100.0) if taxable_base > 0 else 0.0
    markup_pct = (net_profit / totals["breakEvenCostTotal"] * 100.0) if totals["breakEvenCostTotal"] > 0 else 0.0

    return {
        **budget,
        "sections": computed_sections,
        "summary": {
            "directMaterials": round_money(totals["directMaterials"], 2),
            "directLabor": round_money(totals["directLabor"], 2),
            "directEquipment": round_money(totals["directEquipment"], 2),
            "directSubcontract": round_money(totals["directSubcontract"], 2),
            "directCostTotal": round_money(totals["directCostTotal"], 2),
            "overheadTotal": round_money(totals["overheadTotal"], 2),
            "contingencyTotal": round_money(totals["contingencyTotal"], 2),
            "breakEvenCostTotal": round_money(totals["breakEvenCostTotal"], 2),
            "profitTotal": round_money(totals["profitTotal"], 2),
            "subtotalBeforeDiscount": round_money(subtotal_before_discount, 2),
            "discountAmount": round_money(discount_amount, 2),
            "netSubtotal": round_money(net_subtotal, 2),
            "taxableBase": round_money(taxable_base, 2),
            "taxAmount": round_money(tax_amount, 2),
            "grandTotal": round_money(grand_total, 2),
            "netProfit": round_money(net_profit, 2),
            "grossMarginPct": round_money(gross_margin_pct, 2),
            "markupPct": round_money(markup_pct, 2),
            "itemCount": totals["itemCount"],
        },
    }
