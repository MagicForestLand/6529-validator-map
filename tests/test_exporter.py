import datetime
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('validator_map_exporter', ROOT / 'exporter' / 'exporter.py')
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)


class ExporterTests(unittest.TestCase):
    def test_fixture_provenance_matches_snapshot(self):
        fixture_path = ROOT / 'fixtures' / 'network-map.example.json'
        provenance = json.loads((
            ROOT / 'fixtures' / 'network-map.example.provenance.json').read_text())
        self.assertEqual(
            hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
            provenance['sha256'])
        fixture = json.loads(fixture_path.read_text())
        for key in ('generated_at', 'cycle_day', 'accounts', 'machines'):
            self.assertEqual(fixture[key], provenance[key])
        self.assertTrue(provenance['not_live_data'])

    def test_fixture_has_no_sensitive_identifiers(self):
        fixture = json.loads((ROOT / 'fixtures' / 'network-map.example.json').read_text())
        forbidden = {
            'wallet', 'address', 'ip', 'ip_address', 'ipaddress', 'key_id',
            'key_code', 'machine_id', 'machine_code', 'account_id', 'metro',
            'state', 'server', 'hostname', 'certificate', 'auth_hash',
        }
        sensitive_strings = [
            re.compile(r'https?://', re.I),
            re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b'),
            re.compile(r'\b0x[0-9a-f]{40}\b', re.I),
            re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'),
            re.compile(r'\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b', re.I),
            re.compile(r'\b[0-9a-f]{32,64}\b', re.I),
        ]
        def walk(value):
            if isinstance(value, dict):
                normalized = {str(key).lower().replace('-', '_') for key in value}
                self.assertFalse(forbidden.intersection(normalized))
                for key in normalized:
                    self.assertFalse(key.endswith(('_wallet', '_ip', '_address', '_secret')))
                for child in value.values():
                    walk(child)
            elif isinstance(value, list):
                for child in value:
                    walk(child)
            elif isinstance(value, str):
                for pattern in sensitive_strings:
                    self.assertIsNone(pattern.search(value), pattern.pattern)
        walk(fixture)

    def test_documented_install_files_exist(self):
        for path in (
            'exporter/exporter.py', 'exporter/config.example.env',
            'geometry/network-geometry.js',
            'deploy/systemd/6529-validator-map.service',
            'deploy/systemd/6529-validator-map.timer',
        ):
            self.assertTrue((ROOT / path).is_file(), path)

    def test_live_export_is_aggregate_and_uses_configured_label(self):
        network = {'members': {'cycle_day': 20796, 'w': 12, 'accounts': [
            {'machines': [
                {'weight': 7, 'own': True, 'first_signed_day': 20790, 'report': {'country': 'ES', 'continent': 'EUROPE'}},
                {'weight': 5, 'first_signed_day': 20791, 'report': {}},
            ]}
        ]}}
        result = exporter.map_from_network(
            network, now=datetime.datetime(2026, 12, 9, tzinfo=datetime.timezone.utc),
            validator_label='Community node')
        self.assertEqual(result['machines'], 2)
        self.assertEqual(result['machines_declared'], 1)
        self.assertEqual(result['local_validator']['label'], 'Community node')
        self.assertNotIn('accounts', result['country_totals'][0])

    def test_timeline_fills_every_unobserved_day_before_history(self):
        network = {'first_day': 20793, 'first_day_exact': True, 'members': {
            'cycle_day': 20796, 'w': 12, 'accounts': [{'machines': [
                {'weight': 7, 'own': True, 'first_signed_day': 20795,
                 'report': {'country': 'ES', 'continent': 'EUROPE'}},
                {'weight': 5, 'first_signed_day': 20795, 'report': {}},
            ]}]}}
        status = {'history': [
            {'day': 20795, 'agreement': {'key_count': 2}},
            {'day': 20796, 'agreement': {'key_count': 2}},
        ]}

        result = exporter.map_from_network(
            network, now=datetime.datetime(
                2026, 12, 9, tzinfo=datetime.timezone.utc),
            status=status, validator_label='Community node')

        timeline = result['timeline']['items']
        self.assertEqual([item['day'] for item in timeline],
                         [20793, 20794, 20795, 20796])
        for item in timeline[:2]:
            self.assertIsNone(item['machines'])
            self.assertEqual(item['coverage'], 'none')

    def test_write_public_is_atomic_and_world_readable(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'public' / 'map.json'
            exporter.write_public(path, {'format': 1}, '.test-')
            self.assertEqual(json.loads(path.read_text()), {'format': 1})
            self.assertEqual(path.stat().st_mode & 0o777, 0o644)


if __name__ == '__main__':
    unittest.main()
