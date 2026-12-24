"""Compara el material de una partida con el de una referencia de precio.

Una cubierta de granito y una de HPL son el mismo trabajo y se miden igual, pero no cuestan lo mismo. Aquí se reconoce
el material principal de cada nombre, con sus sinónimos, marcas y nombres en inglés (así vienen en muchos modelos).
"""
from __future__ import annotations

import re
from functools import lru_cache
from typing import Dict, FrozenSet, Iterator, List, Optional, Tuple

import rag

# Un material por línea: el primer nombre lo identifica y los demás son otras formas de decirlo.
_SYNONYMS = """
tablaroca, tabla roca, tablayeso, tabla yeso, panel de yeso, placa de yeso, yeso laminado, drywall, gypsum board, gypsum
panel de cemento, placa de cemento, durock, tablacemento, tabla cemento, permabase, cement board
fibrocemento, fiber cement
yeso, plaster
cemento, mortero, cemento arena, cement, mortar
adhesivo, pegazulejo, pega azulejo, pegaporcelanato, pega porcelanato
microcemento
concreto, hormigón, concrete
block, bloque, bloques, block de concreto, bloque de concreto, bloques de concreto
block de vidrio, bloque de vidrio, vitroblock, glass block
tabique, tabiques, ladrillo, brick
tabicón
adobe
tepetate
tezontle
asfalto, asfáltico, asfáltica, asphalt
porcelánico, porcelánica, porcelanato, porcelain
cerámica, cerámico, ceramic
mosaico de vidrio, mosaico veneciano, azulejo de vidrio, venecita
talavera
barro, terracota
pasta
terrazo, terrazzo
mármol, marble
granito, granite
granito compuesto, silgranit, fragranite
cuarzo, silestone, caesarstone, quartz
cuarcita, quartzite
travertino, travertine
ónix, onyx
cantera
basalto, recinto negro, piedra recinto, recinto volcánico
pizarra, slate
piedra sinterizada, superficie sinterizada, sinterizado, sinterizada, dekton, neolith, laminam
superficie sólida, solid surface, corian, krion
piedra, stone
laminado, laminada, laminado plástico, hpl, formica, fenólico, fenólica, laminate
melamina, melamínico, melamínica, melamine
mdf
aglomerado, mdp, particleboard
triplay, multiplay, contrachapado, plywood
osb
tambor
enchapado, enchapada, chapa de madera, chapa natural, veneer
madera laminada, glulam
pino, pine
encino, roble, oak
nogal, walnut
cedro, cedar
caoba, mahogany
caobilla
parota, huanacaxtle
maple, arce
teca, teak
tzalam
cumarú
bambú, bamboo
madera, wood, timber
madera plástica, plastimadera, wpc
acero inoxidable, inoxidable, inox, stainless steel, stainless
acero galvanizado, galvanizado, galvanizada, zintro, galvanized steel, galvanized
hierro fundido, hierro colado, fierro fundido, fierro colado, cast iron
acero, acero laminado, acero rolado, fierro, hierro, metal, metálico, metálica, ptr, steel, iron
aluminio, aluminum, aluminium
cobre, copper
latón, brass
bronce, bronze
vidrio, cristal, glass
vidrio templado, cristal templado, tempered glass
vidrio laminado, cristal laminado, laminated glass
espejo, mirror
policarbonato, polycarbonate
acrílico, acrílica, plexiglas, acrylic
pvc
cpvc
polipropileno, ppr, tuboplus
polietileno, pead, hdpe
pex
poliestireno, unicel, eps, xps
poliuretano
fibra de vidrio, fiberglass
lana mineral, lana de roca, fibra mineral, mineral wool
vinílico, vinílica, vinilo, vinil, vinil acrílico, vinil acrílica, spc, lvt, vinyl
linóleo, linoleum
hule, caucho, rubber
corcho, cork
alfombra, carpet
esmalte, esmaltes, alquidálico, alquidálica, enamel
epóxico, epóxica, epoxi, epoxy
electrostática, electrostático, powder coating
laca, laqueado, laqueada, lacado, lacada, lacquer
barniz, barnizado, barnizada, varnish
piel, cuero, leather
vinipiel, piel sintética, tactopiel, leatherette
tela, textil, fabric
terciopelo, velvet
"""


def _compile() -> Dict[Tuple[str, ...], str]:
    phrases: Dict[Tuple[str, ...], str] = {}
    for line in _SYNONYMS.strip().splitlines():
        names = [n.strip() for n in line.split(",")]
        for name in names:
            phrases[tuple(rag.tokenize(name))] = names[0]
    return phrases


_PHRASES = _compile()
_LONGEST = max(len(p) for p in _PHRASES)
NAMES: FrozenSet[str] = frozenset(_PHRASES.values())

#: Nombres generales. «Madera» acepta una referencia de pino, y en «madera de pino» solo cuenta el pino.
_GENERAL: Dict[str, FrozenSet[str]] = {
    "madera": frozenset(
        "pino encino nogal cedro caoba caobilla parota maple teca tzalam cumarú bambú tambor".split() + ["madera laminada"]
    ),
    "piedra": frozenset("mármol granito cantera travertino ónix pizarra basalto cuarcita".split()),
    "vidrio": frozenset(["vidrio templado", "vidrio laminado"]),
}
#: Palabras que sobran junto a otra más precisa: «poste metálico galvanizado» es galvanizado y «block de concreto», block.
_REDUNDANT: Dict[str, FrozenSet[str]] = {
    **_GENERAL,
    "acero": frozenset(["acero inoxidable", "acero galvanizado", "hierro fundido", "aluminio", "cobre", "latón", "bronce"]),
    "concreto": frozenset(["block", "tabicón"]),
    "cemento": frozenset(["block", "tabicón"]),
    "barro": frozenset(["block", "tabique"]),
    "yeso": frozenset(["tablaroca"]),
}
#: Imitan a otros materiales: «porcelánico mármol» es porcelánico y «MDF melamínico nogal», melamina.
_PRINTED = frozenset(["melamina", "laminado", "vinílico", "porcelánico", "cerámica"])

# Separa el nombre en tramos. Lo que sigue a «uso» no es el material de la partida: «pintura en muros de tablaroca».
_CUT = re.compile(
    r"(?P<uso>\b(?:sobre|para|sin|incluye|incluido|color|imitacion|simil|efecto)\b|\b[ps]/"
    r"|\ben\s+(?:(?:el|la|los|las)\s+)?(?:muros?|pared(?:es)?|plafon(?:es)?|techos?|losas?|pisos?|firmes?|columnas?"
    r"|trabes?|fachadas?|banos?|cocinas?|areas?|zonas?|interior(?:es)?|exterior(?:es)?|color)\b)"
    r"|\b(?:con|y|e|o|mas|tipo|acabado)\b|[,;:()\[\]{}/+|·•–—]|\s-\s"
)


@lru_cache(maxsize=4096)
def main_materials(text: str) -> Tuple[str, ...]:
    """Materiales del primer tramo que menciona alguno: «Gabinete de MDF con cubierta de granito» → (mdf)."""
    for part in _parts(text):
        found = _find(part)
        if found:
            printed = [m for m in found if m in _PRINTED]
            return tuple(printed or [m for m in found if not _REDUNDANT.get(m, frozenset()) & set(found)])
    return ()


def compare(concept: str, name: str, description: str = "") -> Optional[str]:
    """Compara la partida con una referencia:

    'same' mismo material · 'different' otro material · 'item_unknown' la partida no lo dice ·
    'ref_unknown' la referencia no lo dice o es menos precisa · None ninguna lo menciona.
    """
    wanted, offered = main_materials(concept), main_materials(name)
    if not wanted:
        return "item_unknown" if offered else None
    if not offered:
        return "same" if _covers(wanted, main_materials(description)) else "ref_unknown"
    if _covers(wanted, offered):
        return "same"
    # «Puerta de madera» para una de pino: no es otro material, pero tampoco lo confirma.
    return "ref_unknown" if all(any(_accepts(o, w) for w in wanted) for o in offered) else "different"


def plain_words(text: str) -> List[str]:
    """Las palabras de un nombre con cada material dicho de una sola forma, para comparar nombres: «Panel de yeso» y
    «Tablaroca» dan lo mismo."""
    return [material or token for material, token in _scan(rag.tokenize(text))]


def _covers(wanted: Tuple[str, ...], offered: Tuple[str, ...]) -> bool:
    """La referencia tiene todos los materiales pedidos y el principal de ella es uno de ellos."""
    return (
        bool(offered)
        and all(any(_accepts(w, o) for o in offered) for w in wanted)
        and any(_accepts(w, offered[0]) for w in wanted)
    )


def _accepts(asked: str, other: str) -> bool:
    return asked == other or other in _GENERAL.get(asked, frozenset())


def _parts(text: str) -> List[str]:
    clean = rag.strip_accents(str(text or "")).lower()
    parts, start, keep = [], 0, True
    for cut in _CUT.finditer(clean):
        if keep:
            parts.append(clean[start : cut.start()])
        start, keep = cut.end(), cut.group("uso") is None
    if keep:
        parts.append(clean[start:])
    return parts


def _find(part: str) -> List[str]:
    return list(dict.fromkeys(material for material, _ in _scan(rag.tokenize(part)) if material))


def _scan(tokens: List[str]) -> Iterator[Tuple[Optional[str], str]]:
    """Recorre las palabras: el material que nombran, si nombran alguno, y la primera de ellas."""
    i = 0
    while i < len(tokens):
        # Primero la frase más larga: «acero inoxidable» antes que «acero».
        sizes = range(min(_LONGEST, len(tokens) - i), 0, -1)
        size = next((n for n in sizes if tuple(tokens[i : i + n]) in _PHRASES), 0)
        yield (_PHRASES[tuple(tokens[i : i + size])] if size else None), tokens[i]
        i += size or 1
