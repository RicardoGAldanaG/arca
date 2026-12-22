"""Comparación de materiales entre una partida y una referencia de precio."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import materials  # noqa: E402

DRYWALL = "Muro Divisorio de Tablaroca Doble Cara"
TILE = "Suministro y Colocación de Piso Porcelánico 60x60cm"


class MaterialsTest(unittest.TestCase):
    def check(self, expected, pairs):
        for concept, name in pairs:
            with self.subTest(concept=concept, name=name):
                self.assertEqual(materials.compare(concept, name), expected)

    def test_same_material(self):
        self.check("same", [
            ("Muro de tablaroca", DRYWALL),
            ("Muro de panel de yeso a 2 caras", DRYWALL),
            ("Drywall partition 12 cm", DRYWALL),
            ("Piso de porcelanato", TILE),
            ("Áreas cerradas (capa PISO_PORCELANATO)", TILE),
            ("Cubierta de cuarzo", "Cubierta Silestone Blanco Zeus 2 cm"),
            ("Muro de tabique rojo recocido", "Muro de ladrillo rojo"),
            ("Estructura metálica", "Estructura de acero A-36"),
            ("Poste galvanizado 3 5/8", 'Poste Metálico Galvanizado 3-5/8" (3m)'),
            ("Adhesivo para porcelanato", "Adhesivo Pega-Porcelanato (20 kg)"),
            ("Muro de block hueco de concreto 15x20x40", "Muro de block hueco"),
            ("Puerta de madera 0.90 x 2.10", "Puerta de tambor de pino"),
        ])

    def test_other_material(self):
        self.check("different", [
            ("Cubierta de granito", "Cubierta Compacta HPL 18mm"),
            ("Piso de mármol", TILE),
            ("Gabinete de MDF", "Gabinete de melamina"),
            ("Puerta de pino", "Puerta de encino"),
            ("Triplay de pino 18 mm", "Triplay de encino 18 mm"),
            ("Lámina de acero inoxidable cal. 18", "Lámina de Acero Rolado en Frío Cal. 14"),
            ('Tubería de PVC 4"', "Tubería de cobre tipo M"),
            ("Muro de block de concreto 15 cm", "Muro de concreto armado"),
            ("Tarja de acero inoxidable", "Tarja de cocina Silgranit 76 cm"),
            ("Pintura de esmalte sobre tablaroca", "Pintura vinílica sobre tablaroca"),
            ("Vidrio laminado 6+6", "Piso laminado"),
            ("Piso de concreto", "Piso de porcelanato en firme de concreto"),
        ])

    def test_unknown_material(self):
        self.check("item_unknown", [("Piso", TILE), ("Puerta", "Puerta metálica"), ("Pintura en muros de tablaroca", "Pintura vinílica en muros")])
        self.check("ref_unknown", [
            ("Zoclo de MDF 10 cm", "Zoclo negro"),
            ("Puerta de pino", "Puerta de madera"),
            ("Mampara de cristal templado 9 mm", "Mampara de cristal"),
        ])
        self.check(None, [("Silla", "Silla para comedor"), ("Luminaria LED empotrable", "Luminaria colgante")])
        # La descripción de la referencia puede confirmar el material que su nombre no trae.
        self.assertEqual(materials.compare("Muro de tablaroca", "Muro divisorio", "Panel de yeso a dos caras con poste galvanizado"), "same")

    def test_main_material(self):
        cases = {
            "Gabinete de MDF con cubierta de granito": ["mdf"],
            "Pintura vinílica en muros de tablaroca": ["vinílico"],
            "Piso porcelánico tipo mármol": ["porcelánico"],
            "Porcelanato mármol Carrara": ["porcelánico"],
            "Gabinete en MDF melamínico nogal": ["melamina"],
            "Ventana de aluminio color madera": ["aluminio"],
            "Barandal de acero con pasamanos de madera": ["acero"],
            "Tablero de 18 mm · Melamina Nogal": ["melamina"],
            "Muro: Basic Wall:Brick 14 cm": ["tabique"],
            "Bajo Sin Equipo 3 Cajones (60×78×60)": [],
            "": [],
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(list(materials.main_materials(text)), expected)

    def test_table_is_consistent(self):
        names = [n.strip() for line in materials._SYNONYMS.strip().splitlines() for n in line.split(",")]
        self.assertEqual(len(names), len(set(names)), "hay un nombre repetido en la tabla")
        first = {line.split(",")[0].strip() for line in materials._SYNONYMS.strip().splitlines()}
        used = set(materials._PRINTED) | set(materials._REDUNDANT) | set().union(*materials._REDUNDANT.values())
        self.assertEqual(used - first, set(), "una regla usa un material que no está en la tabla")


if __name__ == "__main__":
    unittest.main()
