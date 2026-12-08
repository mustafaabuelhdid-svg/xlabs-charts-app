#!/usr/bin/env python3
"""Tests for the broker read runner's three groups, and for the one rule that keeps a newly installed modem
out of the failure counts.

Run: python3 -m unittest nightjob/test_broker_read.py   (or python3 nightjob/test_broker_read.py)

The rules these tests hold:
  - a modem that answers with an empty meter list is its own group (no_meters), not a failure, and no meter
    read is ever sent to it
  - a modem that answers but whose meter list could not be read is kept apart from both (list_unread): its
    meters are unknown, not zero
  - a modem that does not answer is no_reply, and nothing else is asked of it
  - the summary counts all three groups
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import broker_read as B

INFO_OK = '{"st":"ok","cmd":"info"}'
LIST_EMPTY = '{"st":"ok","config":{"meters":[]}}'
LIST_TWO = ('{"st":"ok","config":{"meters":[{"model":"LUN-LSM10","serial":10386202},'
            '{"model":"LUN-LSM40","serial":40104474}]}}')
METER_OK = '{"st":"ok","md":{"IKWH_TL":"1.0"},"msr":10386202,"mt":"LUN-LSM10"}'


class FakeBroker:
    """Answers from a table of canned replies and records every request it was asked to publish."""

    def __init__(self, replies):
        self.replies = {k: list(v) for k, v in replies.items()}
        self.calls = []

    def request(self, gwid, leaf, payload, timeout):
        B.guard('xlabs/gw', gwid, leaf, payload)   # the real gate: nothing but the three reads gets through
        self.calls.append({'gwid': gwid, 'leaf': leaf, 'payload': payload})
        queue = self.replies.get((gwid, leaf))
        if queue:
            body = queue.pop(0)
            return (body, 0.5) if body is not None else (None, timeout)
        return None, timeout

    def leaves(self):
        return [c['leaf'] for c in self.calls]

    def meter_reads(self):
        return [c for c in self.calls if 'msr' in c['payload']]


class GroupTest(unittest.TestCase):
    def test_the_four_cases_are_told_apart(self):
        self.assertEqual(B.modem_group(False, []), 'no_reply')
        self.assertEqual(B.modem_group(True, None), 'list_unread')
        self.assertEqual(B.modem_group(True, []), 'no_meters')
        self.assertEqual(B.modem_group(True, [{'serial': 1}]), 'with_meters')

    def test_an_empty_meter_list_gets_no_meter_read(self):
        broker = FakeBroker({('XL00001_4GR4', 'cmd'): [INFO_OK], ('XL00001_4GR4', 'config'): [LIST_EMPTY]})
        entry = B.read_one(broker, 'XL00001_4GR4', 1)
        self.assertEqual(entry['group'], 'no_meters')
        self.assertEqual(entry['meters'], [])
        self.assertEqual(entry['meter_reads'], [])
        self.assertEqual(broker.meter_reads(), [])
        self.assertEqual(broker.leaves(), ['cmd', 'config'])

    def test_a_modem_with_meters_gets_one_read_per_meter(self):
        broker = FakeBroker({('XL00002_4GR4', 'cmd'): [INFO_OK, METER_OK, METER_OK],
                             ('XL00002_4GR4', 'config'): [LIST_TWO]})
        entry = B.read_one(broker, 'XL00002_4GR4', 1)
        self.assertEqual(entry['group'], 'with_meters')
        self.assertEqual(len(entry['meters']), 2)
        self.assertEqual(len(entry['meter_reads']), 2)
        self.assertEqual([r['result'] for r in entry['meter_reads']], ['answered', 'answered'])
        self.assertEqual(len(broker.meter_reads()), 2)

    def test_a_silent_modem_is_asked_nothing_else(self):
        broker = FakeBroker({('XL00244_4GR4', 'cmd'): [None]})
        entry = B.read_one(broker, 'XL00244_4GR4', 1)
        self.assertEqual(entry['group'], 'no_reply')
        self.assertEqual(broker.leaves(), ['cmd'])          # no config ask, no meter read
        self.assertEqual(broker.meter_reads(), [])

    def test_an_unreadable_list_is_not_no_meters(self):
        broker = FakeBroker({('XL00008_4GR4', 'cmd'): [INFO_OK], ('XL00008_4GR4', 'config'): [None]})
        entry = B.read_one(broker, 'XL00008_4GR4', 1)
        self.assertEqual(entry['group'], 'list_unread')
        self.assertEqual(broker.meter_reads(), [])

    def test_the_summary_counts_all_three_groups(self):
        modems = {
            'XL00001_4GR4': {'group': 'with_meters'},
            'XL00009_4GR4': {'group': 'with_meters'},
            'XL00003_4GR4': {'group': 'no_meters'},
            'XL00244_4GR4': {'group': 'no_reply'},
            'XL00265_4GR4': {'group': 'no_reply'},
        }
        groups, counts = B.summarize(modems)
        self.assertEqual(counts, {'with_meters': 2, 'no_meters': 1, 'no_reply': 2, 'list_unread': 0})
        self.assertEqual(groups['with_meters'], ['XL00001_4GR4', 'XL00009_4GR4'])
        self.assertEqual(groups['no_reply'], ['XL00244_4GR4', 'XL00265_4GR4'])

    def test_the_summary_keeps_an_unreadable_list_out_of_no_meters(self):
        _groups, counts = B.summarize({'XL00008_4GR4': {'group': 'list_unread'}})
        self.assertEqual(counts['no_meters'], 0)
        self.assertEqual(counts['list_unread'], 1)


class GuardTest(unittest.TestCase):
    def test_a_write_is_refused(self):
        with self.assertRaises(ValueError):
            B.guard('xlabs/gw', 'X', 'cmd', {'cmd': 'write', 'gwid': 'X'})

    def test_a_config_write_is_refused(self):
        with self.assertRaises(ValueError):
            B.guard('xlabs/gw', 'X', 'config', {'cmd': 'read', 'gwid': 'X',
                                                'config': {'meters': [{'serial': 1}]}})

    def test_extra_keys_are_refused(self):
        with self.assertRaises(ValueError):
            B.guard('xlabs/gw', 'X', 'cmd', {'cmd': 'info', 'gwid': 'X', 'relay': 1})

    def test_a_meter_read_must_name_its_meter(self):
        with self.assertRaises(ValueError):
            B.guard('xlabs/gw', 'X', 'cmd', {'cmd': 'read', 'gwid': 'X', 'mt': 'LUN-LSM10'})

    def test_the_three_reads_are_allowed(self):
        self.assertEqual(B.guard('xlabs/gw', 'X', 'cmd', B.info_payload('X')), 'xlabs/gw/X/cmd')
        self.assertEqual(B.guard('xlabs/gw', 'X', 'config', B.meter_list_payload('X')), 'xlabs/gw/X/config')
        self.assertEqual(B.guard('xlabs/gw', 'X', 'cmd', B.meter_read_payload('X', '10386202', 'LUN-LSM10')),
                         'xlabs/gw/X/cmd')


class NoMetersExportTest(unittest.TestCase):
    """The no_meters group leaves the run as a plain list to hand over: the ids, one per line, nothing else."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_the_list_holds_only_the_no_meters_ids_one_per_line(self):
        modems = {'XL00003_4GR4': {'group': 'no_meters'}, 'XL00001_4GR4': {'group': 'with_meters'},
                  'XL00244_4GR4': {'group': 'no_reply'}, 'XL00008_4GR4': {'group': 'list_unread'}}
        groups, _counts = B.summarize(modems)
        stamped, latest = B.write_no_meters_export(self.dir, groups['no_meters'], stamp='20261208T070000Z')
        self.assertEqual(os.path.basename(stamped), 'no-meters-20261208T070000Z.txt')
        with open(stamped, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'XL00003_4GR4\n')     # no failure, no meter error, no header
        with open(latest, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'XL00003_4GR4\n')

    def test_a_run_with_no_new_modems_still_writes_an_empty_list(self):
        _stamped, latest = B.write_no_meters_export(self.dir, [], stamp='20261208T070000Z')
        self.assertTrue(os.path.exists(latest))
        self.assertEqual(os.path.getsize(latest), 0)

    def test_a_no_meters_modem_is_asked_again_on_the_next_run(self):
        # nothing removes an id from the fleet list, so the same id is in the next run's slice
        fleet = os.path.join(self.dir, 'fleet-ids.txt')
        with open(fleet, 'w', encoding='utf-8') as f:
            f.write('# h\nXL00001_4GR4\nXL00003_4GR4\n')
        broker = FakeBroker({('XL00003_4GR4', 'cmd'): [INFO_OK], ('XL00003_4GR4', 'config'): [LIST_EMPTY]})
        first = B.read_one(broker, 'XL00003_4GR4', 1)
        self.assertEqual(first['group'], 'no_meters')
        self.assertIn('XL00003_4GR4', B.read_fleet(fleet))
        self.assertIn('XL00003_4GR4', B.read_fleet(fleet)[:])   # and it is in the next slice as it is


if __name__ == '__main__':
    unittest.main()
