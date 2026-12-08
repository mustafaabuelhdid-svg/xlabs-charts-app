#!/usr/bin/env python3
"""Tests for the fleet list taking the modems the chat sends.

Run: python3 -m unittest nightjob/test_fleet_sync.py

The rules these tests hold:
  - a modem id is only read from free text when it carries the XL prefix, so a meter serial, a unit or a phone
    number in a chat message never becomes a modem in our fleet
  - the merge is a union: an id already there is left where it is, a new one is appended, nothing is removed
    and nothing is reordered, so a modem with no meters can never fall out of the list by being empty
  - without --apply nothing is written; with it there is a full backup and a record naming it
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fleet_sync as F

FLEET = '# xLabs fleet ids: the broker scan + new modems.\nXL00001_4GR4\nXL00002_4GR4\nXL00265_4GR4\n'

CHAT = """السلام عليكم، النهاردة ركبنا 3 عدادات جديدة
XL00412_4GR4 و XL00413 و xl 414
عداد السيريال 10386202 مش راضي يقرا
رقمي 01015886910 لو في حاجة
XL00412_4GR4 تاني (مكرر)
"""


class IdTest(unittest.TestCase):
    def test_the_forms_that_are_a_modem_id(self):
        self.assertEqual(F.norm_id('XL00265_4GR4'), 'XL00265_4GR4')
        self.assertEqual(F.norm_id('XL00265'), 'XL00265_4GR4')
        self.assertEqual(F.norm_id('xl 265'), 'XL00265_4GR4')
        self.assertEqual(F.norm_id('XL265_4gr4'), 'XL00265_4GR4')
        self.assertEqual(F.norm_id('265'), 'XL00265_4GR4')       # bare, only where the caller allows it
        self.assertEqual(F.norm_id(' XL00002_4GR4. '), 'XL00002_4GR4')

    def test_the_things_that_are_not(self):
        for junk in ('', '   ', 'XL', 'XL123456', 'LUN-LSM10', '01015886910', 'meter 10386202', 'XL00265_4GR3'):
            self.assertEqual(F.norm_id(junk), '', junk)

    def test_free_text_gives_only_the_prefixed_ids(self):
        self.assertEqual(F.ids_from_text(CHAT), ['XL00412_4GR4', 'XL00413_4GR4', 'XL00414_4GR4'])

    def test_a_bare_number_in_free_text_is_not_a_modem(self):
        self.assertEqual(F.ids_from_text('عداد 10386202 و 265 و 01015886910'), [])

    def test_a_csv_with_a_gateway_column_accepts_a_bare_number(self):
        text = 'Gateway Name,Meter ID\n412,10386202\nXL00413_4GR4,\n'
        self.assertEqual(F.ids_from_csv(text), ['XL00412_4GR4', 'XL00413_4GR4'])

    def test_a_csv_without_a_gateway_column_falls_back_to_the_prefixed_ids(self):
        self.assertEqual(F.ids_from_csv('serial,model\n10386202,LUN-LSM10\nXL00412_4GR4,x\n'),
                         ['XL00412_4GR4'])


class MergeTest(unittest.TestCase):
    def test_new_ids_are_appended_and_nothing_else_changes(self):
        text, added = F.merge_text(FLEET, ['XL00412_4GR4', 'XL00002_4GR4'])
        self.assertEqual(added, ['XL00412_4GR4'])
        self.assertTrue(text.startswith(FLEET.rstrip('\n')))
        self.assertTrue(text.endswith('XL00412_4GR4\n'))
        self.assertEqual(F.read_fleet_text(text), ['XL00001_4GR4', 'XL00002_4GR4', 'XL00265_4GR4',
                                                   'XL00412_4GR4'])

    def test_the_same_id_twice_is_added_once(self):
        _text, added = F.merge_text(FLEET, ['XL00412_4GR4', 'XL00412_4GR4'])
        self.assertEqual(added, ['XL00412_4GR4'])

    def test_an_id_already_there_is_not_added_again_in_any_case(self):
        _text, added = F.merge_text(FLEET, ['xl00001_4gr4', 'XL00001_4GR4'])
        self.assertEqual(added, [])

    def test_nothing_found_changes_nothing(self):
        text, added = F.merge_text(FLEET, [])
        self.assertEqual((text, added), (FLEET, []))

    def test_a_list_without_a_final_newline_still_gets_one(self):
        text, added = F.merge_text('# h\nXL00001_4GR4', ['XL00002_4GR4'])
        self.assertEqual(added, ['XL00002_4GR4'])
        self.assertEqual(F.read_fleet_text(text), ['XL00001_4GR4', 'XL00002_4GR4'])


class SyncTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.fleet = os.path.join(self.dir, 'fleet-ids.txt')
        with open(self.fleet, 'w', encoding='utf-8') as f:
            f.write(FLEET)
        self.inbox = os.path.join(self.dir, 'chat')
        os.makedirs(self.inbox)
        with open(os.path.join(self.inbox, '2026-12-08.txt'), 'w', encoding='utf-8') as f:
            f.write(CHAT)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_a_plan_writes_nothing_at_all(self):
        res = F.sync(self.fleet, [self.inbox], apply=False)
        with open(self.fleet, encoding='utf-8') as f:
            self.assertEqual(f.read(), FLEET)
        self.assertEqual(sorted(os.listdir(self.dir)), ['chat', 'fleet-ids.txt'])
        self.assertEqual(res['added'], ['XL00412_4GR4', 'XL00413_4GR4', 'XL00414_4GR4'])
        self.assertEqual((res['before'], res['after']), (3, 6))
        self.assertFalse(res['applied'])
        self.assertEqual(res['merged_ids'][-3:], ['XL00412_4GR4', 'XL00413_4GR4', 'XL00414_4GR4'])

    def test_an_applied_sync_appends_and_keeps_a_backup_and_a_record(self):
        res = F.sync(self.fleet, [self.inbox], apply=True)
        self.assertTrue(res['applied'])
        with open(self.fleet, encoding='utf-8') as f:
            written = f.read()
        self.assertTrue(written.startswith('# xLabs fleet ids'))
        self.assertEqual(F.read_fleet_text(written),
                         ['XL00001_4GR4', 'XL00002_4GR4', 'XL00265_4GR4',
                          'XL00412_4GR4', 'XL00413_4GR4', 'XL00414_4GR4'])
        with open(res['backup'], encoding='utf-8') as f:
            self.assertEqual(f.read(), FLEET)          # the backup is the list as it was
        with open(res['record'], encoding='utf-8') as f:
            rec = json.load(f)
        self.assertEqual(rec['added'], res['added'])
        self.assertEqual((rec['before'], rec['after']), (3, 6))
        self.assertEqual(rec['backup'], res['backup'])
        self.assertNotEqual(rec['before_sha256'], rec['after_sha256'])

    def test_a_second_sync_adds_nothing_and_writes_nothing(self):
        F.sync(self.fleet, [self.inbox], apply=True)
        before = sorted(os.listdir(self.dir))
        res = F.sync(self.fleet, [self.inbox], apply=True)
        self.assertEqual(res['added'], [])
        self.assertFalse(res['applied'])
        self.assertEqual(sorted(os.listdir(self.dir)), before)

    def test_a_modem_with_no_meters_is_never_dropped(self):
        # XL00265_4GR4 is the modem that answered with an empty meter list in the field; a merge must keep it
        F.sync(self.fleet, [self.inbox], apply=True)
        self.assertIn('XL00265_4GR4', F.read_fleet(self.fleet))

    def test_only_text_files_in_the_folder_are_read(self):
        with open(os.path.join(self.inbox, 'photo.png'), 'wb') as f:
            f.write(b'\x89PNG\r\n\x1a\nXL00999_4GR4')
        res = F.sync(self.fleet, [self.inbox], apply=False)
        self.assertEqual([s['file'].split('/')[-1] for s in res['sources']], ['2026-12-08.txt'])


if __name__ == '__main__':
    unittest.main()
