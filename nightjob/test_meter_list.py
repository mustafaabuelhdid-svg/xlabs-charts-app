#!/usr/bin/env python3
"""Tests for the meter list read: what the modem reports decides what we keep.

Run: python3 -m unittest nightjob/test_meter_list.py   (or python3 nightjob/test_meter_list.py)

The rule these tests hold: an explicit empty meter list is "not known", never "no meters". Only a list that
actually carries meters replaces what we hold, so a modem answering with an empty config can never wipe a
list we already read from it.
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import xlabs_night_job as J

OLDER_RUN = 900  # a read from an earlier run: what the job holds before this one


class MeterListTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='xl-meterlist-')
        self.store = J.Store(os.path.join(self.dir, 'state.db'))
        self.cfg = dict(J.DEFAULTS)
        self.cfg.update({'topic_prefix': 'xlabs/gw', 'broker': 'not-used'})
        self.run_id = J.open_run(self.store, 'test', resume=False)
        self.job = J.Job(self.cfg, self.store, self.run_id)

    def tearDown(self):
        try:
            self.store.db.close()
        except Exception:
            pass

    def reply(self, body):
        self.job.request = lambda gwid, leaf, payload, timeout: (json.dumps(body), 0.01)

    def seed(self, gwid, serial, model='LUN-LSM10'):
        ts = J.now_ms()
        self.store.many('INSERT INTO device_meters (gwid, serial, model, read_ms, run_id) VALUES (?,?,?,?,?)',
                        [(gwid, serial, model, ts, OLDER_RUN)])
        self.store.many('INSERT INTO meters (gwid, serial, model, first_seen_ms, last_seen_ms) VALUES (?,?,?,?,?)',
                        [(gwid, serial, model, ts, ts)])

    def held(self, gwid):
        return [r[0] for r in self.store.all('SELECT serial FROM device_meters WHERE gwid=? ORDER BY serial', (gwid,))]

    def test_explicit_empty_list_keeps_what_we_hold(self):
        gw = 'XL01402_4GR4'
        self.seed(gw, '40104894')
        self.reply({'st': 'ok', 'config': {'meters': []}})
        self.assertEqual(self.job.read_meter_list(gw, 1, force=True), 0)
        self.assertEqual(self.held(gw), ['40104894'])
        last = self.store.all('SELECT detail FROM events WHERE gwid=? AND kind=? ORDER BY id', (gw, 'meter_list'))[-1][0]
        self.assertEqual(last, 'empty meter list, nothing deleted')

    def test_a_real_list_replaces_what_the_modem_no_longer_reports(self):
        gw = 'XL00001_4GR4'
        self.seed(gw, '10385737')
        self.reply({'st': 'ok', 'config': {'meters': [{'serial': 10388169, 'model': 'LUN-LSM10'}]}})
        self.assertEqual(self.job.read_meter_list(gw, 1, force=True), 1)
        self.assertEqual(self.held(gw), ['10388169'])

    def test_a_reply_without_a_config_changes_nothing(self):
        gw = 'XL01403_4GR4'
        self.seed(gw, '40105075')
        self.reply({'st': 'ok'})
        self.assertEqual(self.job.read_meter_list(gw, 1, force=True), 0)
        self.assertEqual(self.held(gw), ['40105075'])

    def test_an_empty_list_is_recorded_as_an_event(self):
        gw = 'XL01404_4GR4'
        self.reply({'st': 'ok', 'config': {'meters': []}})
        self.job.read_meter_list(gw, 1, force=True)
        rows = self.store.all('SELECT kind, detail FROM events WHERE gwid=?', (gw,))
        self.assertIn(('meter_list', 'empty meter list, nothing deleted'), rows)


if __name__ == '__main__':
    unittest.main(verbosity=2)
