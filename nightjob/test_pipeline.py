#!/usr/bin/env python3
"""Tests for the pipeline: the wait, the range scan, and the one place it leaves behind.

Run: python3 -m unittest nightjob/test_pipeline.py

The rules these tests hold:
  - the run waits for anything already running instead of colliding with it, and does not start at all when the
    wait runs out
  - the scan only ever publishes info/cmd, and the ids it finds that are not in the list are added on top of it,
    with nothing removed
  - the sheet rows carry what the device answered, and nothing invented
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import broker_read as B
import fleet_sync as F
import pipeline as P

INFO_OK = '{"st":"ok","cmd":"info"}'
LIST_EMPTY = '{"st":"ok","config":{"meters":[]}}'


class FakeBroker:
    def __init__(self, answers):
        self.answers = set(answers)
        self.calls = []

    def request(self, gwid, leaf, payload, timeout):
        B.guard('xlabs/gw', gwid, leaf, payload)
        self.calls.append({'gwid': gwid, 'leaf': leaf, 'payload': payload})
        return (INFO_OK, 0.2) if gwid in self.answers else (None, timeout)


class WaitTest(unittest.TestCase):
    def test_nothing_running_starts_at_once(self):
        waited, go = P.wait_for_idle(lambda: False, sleeper=lambda s: None, say=lambda *a: None)
        self.assertEqual((waited, go), (0, True))

    def test_it_waits_for_the_job_in_front_of_it(self):
        ticks = {'n': 0}

        def busy():
            ticks['n'] += 1
            return ticks['n'] <= 3

        slept = []
        waited, go = P.wait_for_idle(busy, wait_seconds=600, poll=15, sleeper=slept.append,
                                     say=lambda *a: None)
        self.assertTrue(go)
        self.assertEqual(waited, 45)
        self.assertEqual(slept, [15, 15, 15])

    def test_it_does_not_start_when_the_wait_runs_out(self):
        slept = []
        waited, go = P.wait_for_idle(lambda: True, wait_seconds=30, poll=15, sleeper=slept.append,
                                     say=lambda *a: None)
        self.assertFalse(go)
        self.assertEqual(waited, 30)


class LockTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, 'run.lock')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_a_taken_lock_is_held_and_dropped(self):
        lk = P.Lock(self.path).take()
        self.assertTrue(P.Lock(self.path).held())
        lk.drop()
        self.assertFalse(P.Lock(self.path).held())

    def test_a_stale_lock_is_not_held(self):
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump({'at': 1, 'pid': 1}, f)
        self.assertFalse(P.Lock(self.path).held())


class ScanTest(unittest.TestCase):
    def test_the_range_is_the_ids_the_broker_uses(self):
        self.assertEqual(P.scan_ids(1, 3), ['XL00001_4GR4', 'XL00002_4GR4', 'XL00003_4GR4'])

    def test_the_scan_asks_info_only_and_keeps_the_range_order(self):
        broker = FakeBroker({'XL00002_4GR4', 'XL00001_4GR4'})
        answered, _secs = P.scan_range(broker, P.scan_ids(1, 4), 2, 1, say=lambda *a: None)
        self.assertEqual(answered, ['XL00001_4GR4', 'XL00002_4GR4'])
        self.assertEqual({c['leaf'] for c in broker.calls}, {'cmd'})
        self.assertEqual({c['payload']['cmd'] for c in broker.calls}, {'info'})

    def test_what_answered_and_is_new_is_added_on_top_and_nothing_is_removed(self):
        with tempfile.TemporaryDirectory() as d:
            fleet = os.path.join(d, 'fleet-ids.txt')
            with open(fleet, 'w', encoding='utf-8') as f:
                f.write('# h\nXL00001_4GR4\nXL00003_4GR4\n')
            text = open(fleet, encoding='utf-8').read()
            next_text, added = F.merge_text(text, ['XL00001_4GR4', 'XL00002_4GR4'])
            self.assertEqual(added, ['XL00002_4GR4'])
            self.assertEqual(F.read_fleet_text(next_text),
                             ['XL00001_4GR4', 'XL00003_4GR4', 'XL00002_4GR4'])


class StateTest(unittest.TestCase):
    def state(self):
        return {'finished': '2026-12-08T05:00:00+00:00', 'seconds': 12.0, 'fleet_ids': 3,
                'scan': {'asked': 4, 'answered': 2, 'added': ['XL00002_4GR4'], 'seconds': 1.0},
                'counts': {'with_meters': 1, 'no_meters': 1, 'no_reply': 1, 'list_unread': 0},
                'modems_asked': 3, 'meters_asked': 2, 'meters_answered': 2, 'meters_failed': 0,
                'meters_no_model': 0, 'no_meters_export': 'out/no-meters.txt',
                'tally': {'meters_online': 2, 'meters_offline': 0, 'meters_in_fault': 0,
                          'modems_read_fine': 1, 'modems_no_reply': 1,
                          'modems_empty_list': 1, 'modems_list_unread': 0},
                'faults': [], 'faults_export': 'out/faults.csv',
                'modems': {'XL00001_4GR4': {'group': 'with_meters', 'meters': [{'serial': '1'}, {'serial': '2'}],
                                            'meter_reads': [{'result': 'answered', 'online': True, 'fault': None},
                                                            {'result': 'answered', 'online': True, 'fault': None}]},
                           'XL00003_4GR4': {'group': 'no_meters', 'meters': [], 'meter_reads': []},
                           'XL00004_4GR4': {'group': 'no_reply', 'detail': 'no reply to attempt 3 of 3',
                                            'meters': [], 'meter_reads': []}}}

    def test_the_one_place_says_the_three_groups_and_the_scan(self):
        text = P.state_text(self.state())
        self.assertIn('scan: 4 ids asked, 2 answered, 1 added on top', text)
        self.assertIn('1 with meters, 1 answered with no meters, 1 no reply', text)
        self.assertIn('no_meters list to hand over: 1 ids', text)
        self.assertIn('meters online 2, meters offline 0, meters in fault 0', text)
        self.assertIn('modems read fine 1, modems with an empty list 1, modems with no reply 1, meters in fault 0',
                      text)
        self.assertIn('faults list: 0 rows in out/faults.csv', text)

    def test_the_sheet_rows_come_from_what_the_device_answered(self):
        rows = {r['gateway']: r for r in P.sheet_rows(self.state())}
        self.assertEqual(rows['XL00001_4GR4']['meters_on_modem'], 2)
        self.assertEqual(rows['XL00001_4GR4']['meters_read'], 2)
        self.assertEqual(rows['XL00003_4GR4']['state'], 'no_meters')
        self.assertEqual(rows['XL00003_4GR4']['meters_on_modem'], 0)
        self.assertEqual(rows['XL00004_4GR4']['state'], 'no_reply')
        self.assertIn('no reply', rows['XL00004_4GR4']['detail'])


if __name__ == '__main__':
    unittest.main()
