"""Validate handoff examples offline. Run with Python 3.9 or newer."""
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]

def load(filename):
    return json.loads((ROOT / 'docs' / filename).read_text(encoding='utf-8'))

def check(condition, detail):
    if not condition:
        raise ValueError(detail)

def workday(day):
    return day.weekday() != 6

def working_date(start, days):
    day = date.fromisoformat(start)
    while days:
        day += timedelta(days=1)
        if workday(day):
            days -= 1
    return day.isoformat()

def check_finance(data, vectors):
    first, last = vectors['period_start'], vectors['as_of']
    actual = {currency: Counter() for currency in vectors['finance']}
    projects = {row['code']: row for row in data['projects']}
    obligations = {item['id']: item for item in data['obligations']}
    check(len(obligations) == len(data['obligations']), 'duplicate obligation')
    for project in projects.values():
        rows = [item for item in obligations.values() if item['project'] == project['code']]
        check(sum(item['principal_minor'] for item in rows) == project['value_minor'], project['code'])
        check(sum(item['percent'] for item in rows) == 100, 'schedule percentage')
        check(all(item['currency'] == project['currency'] for item in rows), 'currency mismatch')
        if first <= project['won_at'][:10] <= last:
            actual[project['currency']]['booked_minor'] += project['value_minor']
    allocated = Counter()
    for invoice in data['invoices']:
        schedule = obligations[invoice['obligation_id']]
        check(schedule['project'] == invoice['project'] and schedule['currency'] == invoice['currency'], invoice['number'])
        check(invoice['total_minor'] == invoice['subtotal_minor'] + invoice['tax_minor'], 'tax split')
        allocated[schedule['id']] += invoice['subtotal_minor']
        check(allocated[schedule['id']] <= schedule['principal_minor'], 'overbilled demo schedule')
        result = actual[invoice['currency']]
        if invoice['issue_date'] > last:
            continue
        if invoice['issue_date'] >= first:
            result['invoiced_minor'] += invoice['total_minor']
        due = invoice['total_minor']
        for receipt in invoice['payments']:
            check(receipt['received_on'] >= invoice['issue_date'], 'receipt before invoice')
            if receipt['received_on'] <= last:
                due -= receipt['amount_minor'] + receipt['tds_minor']
                if receipt['received_on'] >= first:
                    result['cash_minor'] += receipt['amount_minor']
                    result['tds_minor'] += receipt['tds_minor']
        check(due >= 0, 'overpayment in demo')
        result['outstanding_minor'] += due
        if invoice['due_date'] < last:
            result['overdue_minor'] += due
    for currency, expected in vectors['finance'].items():
        result = actual[currency]
        result['settled_minor'] = result['cash_minor'] + result['tds_minor']
        check({key: result[key] for key in expected} == expected, 'report totals for ' + currency)
    for case in vectors['release_cases']:
        obligations = case['obligations']
        paid = bool(obligations) and all(item in ('settled','post_release_unpaid') for item in obligations)
        financial = not case['gate'] or case.get('release_override_for_requested',False) or paid
        check((case['member'] and case['creative'] and financial) == case['allow'], case['name'])
    case = vectors['usd_writeoff_case']
    due = case['invoice_minor'] - case['cash_minor'] - case['tds_minor'] - case['approved_writeoff_minor']
    check(due == case['before_reversal_due_minor'] and due + case['reversal_minor'] == case['after_reversal_due_minor'], 'USD reversal')

def check_production(data, vectors):
    expected = data['permission_expectations']
    projects = {row['code']: row for row in data['projects']}
    for key, rules in expected.items():
        if not isinstance(rules, dict):
            continue
        allowed = rules.get('sees_projects')
        if isinstance(allowed, list):
            user = key.split('_')[0]
            visible = {code for code, pr in projects.items() if user in pr['members'] and pr['stage'] != 'won'}
            check(visible == set(allowed), 'membership ' + key)
    bookings = Counter()
    for row in data['dated_bookings']:
        check(projects[row['project']]['members'][row['artist']] == 'artist', 'booking membership')
        if '2026-11-23' <= row['date'] <= '2026-11-28':
            bookings[row['artist']] += row['minutes']
    check(dict(bookings) == vectors['weekly_booking_minutes'], 'weekly bookings')
    rounds = Counter(row['project'] for row in data['review_rounds'] if row['counted'])
    milestones = {row['id']: row for row in data['milestones']}
    versions = {row['id']: row for row in data['versions']}
    comments = {row['id']: row for row in data['comments']}
    for pr in projects.values():
        check(pr.get('rounds_used',0) == rounds[pr['code']], 'round count ' + pr['code'])
        if 'brief_snapshot' in pr:
            baseline = working_date(pr['brief_locked_at'],pr['contract_days'])
            check(baseline == pr['original_due_date'], 'baseline '+pr['code'])
            check(working_date(baseline,pr.get('client_wait_days',0)) == pr['current_due_date'], 'due date '+pr['code'])
            if pr['payment_terms']['advance_required']:
                before = pr['brief_locked_at']
                oid = pr['code']+'-i1'
                amount = next(o['principal_minor'] for o in data['obligations'] if o['id']==oid)
                paid = sum(r['amount_minor']+r['tds_minor'] for i in data['invoices'] if i['obligation_id']==oid for r in i['payments'] if r['received_on']<=before)
                override = any(o['project']==pr['code'] and o['at'][:10]<=before for o in data['advance_overrides'])
                check(paid >= amount or override, 'unexplained advance exception '+pr['code'])
    for v in versions.values():
        project = projects[milestones[v['milestone']]['project']]
        check(v['deliverable_id'] in [d['id'] for d in project['deliverables']], 'version deliverable')
    for comment in comments.values():
        check(comment['asset_id'] in versions[comment['version']]['asset_ids'], 'comment anchor')
        if comment.get('resolution'):
            dest=comment['resolution']
            check(dest['asset_id'] in versions[dest['version']]['asset_ids'], 'mapped fix')
    for item in data['review_rounds']:
        check(versions[item['version']]['visibility']=='shared', 'round on internal version')
        for ref in item['comment_revisions']:
            comment=comments[ref['comment']]
            check(comment['version']==item['version'] and comment['revision']==ref['revision'] and comment['status']!='draft','round snapshot')
    group = vectors['parallel_groups_days']
    check(sum(max(g) for g in group['groups']) == group['elapsed_workdays'], 'critical path')
    delay = vectors['delay_case']
    minutes = set()
    for kind,start,end in delay['intervals']:
        if kind in ('critical_wait','hold'):
            minutes.update(range(start,end))
    check(len(minutes) == delay['net_minutes'], 'union of overlapping waits and holds')
    check(working_date(delay['baseline'], (len(minutes)+479)//480) == delay['adjusted_due'], 'delay adjustment')
    window = vectors['review_window']
    t = datetime.fromisoformat(window['start'])
    remaining = window['working_minutes']
    while remaining:
        if workday(t) and t.date().isoformat() not in window['holidays'] and 9<=t.hour<17:
            remaining-=1
        t+=timedelta(minutes=1)
    check(t.isoformat(timespec='minutes') == window['expected_end'], 'working-hour deadline')
    case = vectors['free_reopen_case']
    free = case['new_count']==0 and case['reopen_count']>0
    check(free == case['allow_submission'] and case['used_before'] == case['used_after'],'free reopen at limit')

class References(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs=[]
    def handle_starttag(self, tag, attrs):
        for attr, value in attrs:
            if attr in ('src','href') and value:
                self.refs.append(value)

def check_files():
    for file in sorted(ROOT.rglob('*')):
        if file.suffix in ('.md','.html','.css'):
            content=file.read_text(encoding='utf-8')
            if file.suffix=='.html':
                parser=References()
                parser.feed(content)
                links=parser.refs
            elif file.suffix=='.md':
                links=re.findall(r'\]\(([^ )]+)\)',content)
            else:
                links=[x.strip('"\'') for x in re.findall(r'url\(([^)]+)\)',content)]
            for link in links:
                url=urlsplit(link)
                if not url.scheme and url.path:
                    check((file.parent/url.path).is_file(),f'{file.name}: missing {url.path}')
    criteria=(ROOT/'docs/ACCEPTANCE.md').read_text(encoding='utf-8')
    cases=re.findall(r'^\| ([A-Z]+-\d+) \|',criteria,re.M)
    check(len(cases)==21 and len(set(cases))==21,'acceptance catalogue')
    return len(cases)

def main():
    data, vectors=load('seed-data.json'), load('test-vectors.json')
    check_finance(data,vectors)
    check_production(data,vectors)
    cases=check_files()
    print(f'PASS: two currencies, {len(vectors["release_cases"])} release cases, access fixtures, dates, bookings, review anchors, local links, {cases} acceptance IDs.')

if __name__=='__main__':
    try:
        main()
    except (ValueError, KeyError, OSError) as exc:
        sys.exit('FAIL: '+str(exc))
