#!/usr/bin/env python3
"""Tests for the probe's own output lines: a device that does not answer must read as NO REPLY, never crash.

Run: python3 -m unittest nightjob/test_probe.py   (or python3 nightjob/test_probe.py)

The rule these tests hold: a silent device has no round-trip time, so the reply line is built from the body,
not from a number that may not exist. Before this, a probe of a dead modem raised a TypeError while printing
"reply after %.2fs" with rtt=None and the endpoint reported a traceback instead of an answer.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import xlabs_night_job as J


class ProbeLineTest(unittest.TestCase):
    def test_silent_modem_reads_as_no_reply(self):
        self.assertEqual(J.probe_reply_line('XL01800_4GR4', None, None), 'probe XL01800_4GR4: NO REPLY')

    def test_answering_modem_keeps_its_round_trip(self):
        self.assertEqual(J.probe_reply_line('XL00002_4GR4', '{"st":"ok"}', 1.234), 'probe XL00002_4GR4: reply after 1.23s')

    def test_an_answer_without_a_time_still_prints(self):
        self.assertEqual(J.probe_reply_line('XL00002_4GR4', '{"st":"ok"}', None), 'probe XL00002_4GR4: reply after 0.00s')

    def test_empty_body_counts_as_no_reply(self):
        self.assertEqual(J.probe_reply_line('XL00002_4GR4', '', 2.0), 'probe XL00002_4GR4: NO REPLY')

    def test_silent_meter_reads_as_no_reply(self):
        self.assertEqual(J.probe_meter_line('XL00265_4GR4', '20671286', 'ISk-MT174', None, None),
                         "meter read XL00265_4GR4/20671286 mt='ISk-MT174': NO REPLY")

    def test_answering_meter_keeps_its_round_trip(self):
        self.assertEqual(J.probe_meter_line('XL00002_4GR4', '10386202', 'LUN-LSM10', '{"md":{}}', 0.5),
                         "meter read XL00002_4GR4/10386202 mt='LUN-LSM10': reply after 0.50s")


if __name__ == '__main__':
    unittest.main()
