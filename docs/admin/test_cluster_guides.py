"""Focused console operator documentation contract checks."""
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET


ADMIN = Path(__file__).resolve().parent


class ConsoleClusterGuideContract(unittest.TestCase):
    def test_authenticated_routes_and_safe_mutations(self):
        guide = (ADMIN / "cluster-operations.md").read_text()
        for required in (
            "GET /api/admin/cluster/ingress", "PUT /api/admin/cluster/ingress",
            "GET /api/admin/cluster/performance",
            "GET /api/orgs/{org}/apps/{app}/performance",
            "RT_AUTO_BALANCE=1", "allowlist", "generation", "409", "403",
            "--cluster", "--node", "--haproxy", "--ssh-key", "--non-interactive",
            "fencing", "rollback", "rt_nodes", "rt_http", "RT_INGRESS_CONFIG",
        ):
            with self.subTest(required=required):
                self.assertIn(required, guide)

    def test_local_diagrams_have_static_accessible_fallback(self):
        ns = {"s": "http://www.w3.org/2000/svg"}
        for name in ("cluster-flow.svg", "cluster-data.svg"):
            path = ADMIN / "assets" / name
            root = ET.parse(path).getroot()
            with self.subTest(diagram=name):
                self.assertEqual(root.attrib.get("role"), "img")
                self.assertIsNotNone(root.find("s:title", ns))
                self.assertIsNotNone(root.find("s:desc", ns))
                source = path.read_text()
                self.assertIn("prefers-reduced-motion: reduce", source)
                self.assertIn("animation: none", source)
                self.assertNotIn("<script", source)


if __name__ == "__main__":
    unittest.main()
