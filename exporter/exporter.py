#!/usr/bin/env python3
"""Publish a strictly validated, privacy-preserving 6529 network map.

Reads only localhost GET endpoints. Never publishes admin sessions, keys,
control endpoints, configuration, exact machine locations or local service metadata.
"""
import collections
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import urllib.error
from urllib.request import urlopen

NETWORK = os.environ.get('VALIDATOR_MAP_NETWORK_URL', 'http://127.0.0.1:25480/api/v1/network')
CHAIN = os.environ.get('VALIDATOR_MAP_CHAIN_URL', 'http://127.0.0.1:25480/api/v1/chain')
BLOCKS_BASE = os.environ.get('VALIDATOR_MAP_BLOCKS_BASE_URL', 'http://127.0.0.1:25480/api/v1/awards/network/day/')
STATUS = os.environ.get('VALIDATOR_MAP_STATUS_URL', '')
MAP_OUTPUT = Path(os.environ.get(
    'VALIDATOR_MAP_OUTPUT', '/var/lib/6529-validator-map/public/network-map.json'))
MAP_GEOMETRY = Path(os.environ.get(
    'VALIDATOR_MAP_GEOMETRY', '/usr/local/share/6529-validator-map/network-geometry.js'))
STATE_DIRECTORY = Path(os.environ.get(
    'VALIDATOR_MAP_STATE_DIRECTORY', '/var/lib/6529-validator-map/state'))
UPTIME_STATE = STATE_DIRECTORY / 'participation.json'
TIMELINE_STATE = STATE_DIRECTORY / 'network-timeline.json'
ROSTER_ARCHIVE_INDEX = ('https://raw.githubusercontent.com/Casa-NUA/'
                        '6529-network-data/main/docs/data/days/index.json')
ROSTER_ARCHIVE_DAY = ('https://raw.githubusercontent.com/Casa-NUA/'
                      '6529-network-data/main/docs/data/days/{}.json')
MAP_GEOMETRY_PREFIX = 'export const NETWORK_GEOMETRY = '
ENABLE_PUBLIC_ARCHIVE = os.environ.get(
    'VALIDATOR_MAP_ENABLE_PUBLIC_ARCHIVE', '0') == '1'
ACTIVITY_MIN_SAMPLES = 30
ACTIVITY_MIN_SAMPLE_INTERVAL = 60
ACTIVITY_SAMPLE_SECONDS = 120
ACTIVITY_WINDOW_SECONDS = 15 * 60
ADDRESS = re.compile(r'^0x[0-9a-fA-F]{40}$')
COUNTRY = re.compile(r'^[A-Z]{2}$')
KEY_CODE = re.compile(r'^[0-9a-f]{8}$')
CONTINENTS = {
    'AFRICA': 'Africa',
    'ASIA': 'Asia',
    'EUROPE': 'Europe',
    'NORTH_AMERICA': 'North America',
    'OCEANIA': 'Oceania',
    'SOUTH_AMERICA': 'South America',
}


def fetch(url):
    with urlopen(url, timeout=12) as response:
        return json.load(response)


def integer(x, label):
    if isinstance(x, bool) or not isinstance(x, int) or x < 0:
        raise ValueError('invalid ' + label)
    return x


def map_validator_label(value=None):
    """Return a safe display label for the validator connected to this exporter."""
    label = value if value is not None else os.environ.get(
        'VALIDATOR_MAP_LABEL', 'This validator')
    if (not isinstance(label, str) or not 1 <= len(label.strip()) <= 64 or
            any(ord(character) < 32 or ord(character) == 127 for character in label)):
        raise ValueError('invalid map validator label')
    return label.strip()


def weights(x):
    if not isinstance(x, list):
        raise ValueError('missing weight arrays')
    return collections.Counter(integer(v, 'weight') for v in x if v > 0)


def load_country_continents(path=MAP_GEOMETRY):
    """Read the site's validated ISO country-to-continent table.

    Some validator reports now provide a country without repeating its
    continent. The country is still self-reported; this lookup only supplies
    the deterministic parent region used by the aggregate map.
    """
    raw = path.read_text(encoding='utf-8')
    if (len(raw) > 500000 or raw.count(MAP_GEOMETRY_PREFIX) != 1 or
            not raw.endswith(';\n')):
        raise ValueError('invalid map geometry wrapper')
    geometry = json.loads(raw.split(MAP_GEOMETRY_PREFIX, 1)[1][:-2])
    if not isinstance(geometry, dict):
        raise ValueError('invalid map geometry object')
    countries = geometry.get('countries')
    if geometry.get('format') != 4 or not isinstance(countries, dict):
        raise ValueError('invalid map geometry countries')
    result = {}
    for country, value in countries.items():
        if (not isinstance(country, str) or not COUNTRY.fullmatch(country) or
                not isinstance(value, list) or len(value) != 2 or
                value[0] not in CONTINENTS):
            raise ValueError('invalid map country continent')
        result[country] = value[0]
    if len(result) < 200:
        raise ValueError('incomplete map country continents')
    return result


def _machine_observations(network, country_continents):
    """Return private, stable observation keys plus coarse public geography.

    Keys are one-way hashes of the account and validator key identifiers. They
    are kept only in the private runtime state and never enter the public map.
    Physical availability is supplied separately from recent chain activity;
    roster membership itself does not prove that a remote machine is online.
    """
    members = network.get('members') if isinstance(network, dict) else None
    accounts = members.get('accounts') if isinstance(members, dict) else None
    if not isinstance(accounts, list):
        raise ValueError('network accounts unavailable for uptime')
    observed = {}
    for account in accounts:
        if not isinstance(account, dict):
            raise ValueError('invalid uptime account')
        account_id = account.get('wallet')
        machines = account.get('machines')
        if not isinstance(machines, list):
            raise ValueError('invalid uptime machines')
        if not isinstance(account_id, str) or not 1 <= len(account_id) <= 256:
            continue
        for machine in machines:
            if not isinstance(machine, dict):
                raise ValueError('invalid uptime machine')
            key_id = machine.get('key_id')
            if not isinstance(key_id, str) or not 1 <= len(key_id) <= 256:
                continue
            report = machine.get('report') or {}
            if not isinstance(report, dict):
                raise ValueError('invalid uptime machine report')
            continent = report.get('continent')
            country = report.get('country')
            if country is not None:
                if not isinstance(country, str) or not COUNTRY.fullmatch(country):
                    raise ValueError('invalid uptime country')
                continent = continent or country_continents.get(country)
            if continent is not None and continent not in CONTINENTS:
                raise ValueError('invalid uptime continent')
            identity = hashlib.sha256(
                (account_id + '\0' + key_id).encode('utf-8')).hexdigest()
            if identity in observed:
                raise ValueError('duplicate uptime machine')
            observed[identity] = {
                'code': machine.get('code'),
                'continent': continent,
                'country': country,
                'own': machine.get('own') is True,
                'first_signed_day': machine.get('first_signed_day'),
                'last_signed_day': machine.get('last_signed_day'),
                'signed_30': machine.get('signed_30'),
                'today': machine.get('today'),
            }
    return observed


def _load_uptime_state(path):
    if not path.exists():
        return {'format': 4, 'last_sample_at': 0, 'activity_backfilled': False,
                'last_activity_height': -1, 'machines': {}}
    if path.stat().st_size > 20_000_000:
        raise ValueError('uptime state too large')
    state = json.loads(path.read_text(encoding='utf-8'))
    if (not isinstance(state, dict) or state.get('format') not in (1, 2, 3, 4) or
            not isinstance(state.get('last_sample_at'), int) or
            not isinstance(state.get('machines'), dict) or
            len(state['machines']) > 10000):
        raise ValueError('invalid uptime state')
    if state['format'] == 1:
        for machine in state['machines'].values():
            buckets = machine.get('buckets')
            if not isinstance(buckets, dict):
                raise ValueError('invalid legacy uptime buckets')
            online = total = 0
            hours = []
            for key, value in buckets.items():
                if (not isinstance(key, str) or not key.isdigit() or
                        not isinstance(value, list) or len(value) != 2 or
                        not all(isinstance(item, int) and item >= 0
                                for item in value) or value[0] > value[1]):
                    raise ValueError('invalid legacy uptime bucket')
                hours.append(int(key))
                online += value[0]
                total += value[1]
            machine['first_seen'] = min(hours) * 3600 if hours else machine['last_seen']
            machine['online_samples'] = online
            machine['total_samples'] = total
            machine.pop('buckets', None)
        state['format'] = 2
    if state['format'] == 2:
        # Roster presence was not a physical-online signal. Restart these
        # counters and backfill them from real chain activity instead.
        state = {'format': 3, 'last_sample_at': 0, 'machines': {}}
    if state['format'] == 3:
        # Preserve the already accumulated daily-signing counters, but replace
        # the 24-hour availability experiment with lifetime chain participation.
        # The next successful export rebuilds it from this node's local archive.
        for machine in state['machines'].values():
            for key in list(machine):
                if key.startswith('physical_') or key.startswith('activity_'):
                    machine.pop(key, None)
            machine.update({
                'activity_positive': 0, 'activity_total': 0,
                'activity_since': 0, 'activity_last_seen': 0,
                'activity_votes': 0, 'activity_proposals': 0,
            })
        state.update(format=4, last_sample_at=0, activity_backfilled=False,
                     last_activity_height=-1)
    if (not isinstance(state.get('activity_backfilled'), bool) or
            not isinstance(state.get('last_activity_height'), int) or
            state['last_activity_height'] < -1):
        raise ValueError('invalid activity state')
    fallback_days = state.get('activity_fallback_days', [])
    if (not isinstance(fallback_days, list) or len(fallback_days) > 400 or
            not all(isinstance(day, int) and 15000 < day < 100000
                    for day in fallback_days)):
        raise ValueError('invalid activity fallback state')
    return state


def _write_private(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(data, separators=(',', ':'), ensure_ascii=True)
    fd, name = tempfile.mkstemp(prefix='.uptime-', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as file:
            file.write(serialized)
            file.write('\n')
        os.chmod(name, 0o600)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def _metric_reading(machine, prefix, minimum):
    positive = machine.get(prefix + '_positive')
    total = machine.get(prefix + '_total')
    since = machine.get(prefix + '_since')
    if (not isinstance(positive, int) or not isinstance(total, int) or
            not isinstance(since, int) or positive < 0 or total < positive):
        raise ValueError('invalid availability counters')
    basis_points = round(10000 * positive / total) if total >= minimum else None
    reading = [basis_points, total, since]
    if prefix == 'activity':
        last_seen = machine.get('activity_last_seen')
        votes = machine.get('activity_votes')
        proposals = machine.get('activity_proposals')
        if (not isinstance(last_seen, int) or not isinstance(votes, int) or
                not isinstance(proposals, int) or last_seen < 0 or
                votes < 0 or proposals < 0):
            raise ValueError('invalid activity evidence')
        reading.extend([last_seen, votes, proposals])
    return reading


def _activity_events(since, now, after_height=-1, allow_incomplete=False,
                     require_head=True):
    """Return locally recorded work, optionally over the complete chain history.

    The local validator remains the authoritative source. ``after_height`` is
    used only for cumulative evidence counters; the rolling-window timestamps
    still include the requested lookback so a refresh cannot create a false
    offline sample at its boundary.
    """
    chain = fetch(CHAIN)
    start = integer(chain.get('start_time'), 'chain start')
    slot_ms = integer(chain.get('slot_ms'), 'chain slot length')
    head = chain.get('head')
    if (slot_ms == 0 or not isinstance(head, dict) or
            (require_head and
             abs(now * 1000 - integer(head.get('time'), 'chain head time')) > 120000)):
        raise ValueError('chain head is stale')
    head_height = integer(head.get('height'), 'chain head height')
    since = max(start // 1000, since if since is not None else start // 1000)
    after = max(-1, ((since * 1000 - start) // slot_ms) - 1)
    events = collections.defaultdict(
        lambda: {'times': [], 'votes': 0, 'proposals': 0})
    pages = 0
    previous_height = None
    max_height = after_height
    missing_days = []
    fallback_before_height = {}
    for day in range(since // 86400, now // 86400 + 1):
        cursor = after
        while True:
            pages += 1
            if pages > 2000:
                raise ValueError('too many activity pages')
            query = '?limit=240' + ('' if cursor < 0 else '&after_slot=' + str(cursor))
            try:
                page = fetch(BLOCKS_BASE + str(day) + '/blocks' + query)
            except urllib.error.HTTPError as exc:
                if exc.code == 404:
                    if allow_incomplete:
                        missing_days.append(day)
                        previous_height = None
                        break
                raise
            if (not isinstance(page, dict) or page.get('day') != day or
                    not isinstance(page.get('rows'), list)):
                raise ValueError('incomplete chain activity')
            recorded = page.get('recorded')
            if recorded not in ('all', 'part', 'none'):
                raise ValueError('invalid chain activity coverage')
            if recorded != 'all':
                if not allow_incomplete:
                    raise ValueError('incomplete chain activity')
                missing_days.append(day)
                if recorded == 'none':
                    previous_height = None
                    break
                if page['rows']:
                    fallback_before_height[day] = min(
                        fallback_before_height.get(day, page['rows'][0].get('height')),
                        page['rows'][0].get('height'))
                previous_height = None if cursor == after else previous_height
            for row in page['rows']:
                if not isinstance(row, dict) or not isinstance(row.get('votes'), list):
                    raise ValueError('invalid activity row')
                height = integer(row.get('height'), 'block height')
                block_time = integer(row.get('time'), 'block time') // 1000
                if previous_height is not None and height != previous_height + 1:
                    raise ValueError('chain activity has a block gap')
                previous_height = height
                max_height = max(max_height, height)
                proposer = row.get('proposer')
                code = proposer.get('key_code') if isinstance(proposer, dict) else None
                if KEY_CODE.fullmatch(code or '') and since <= block_time <= now + 120:
                    events[code]['times'].append(block_time)
                    if height > after_height:
                        events[code]['proposals'] += 1
                for vote in row['votes']:
                    if not isinstance(vote, dict):
                        raise ValueError('invalid activity vote')
                    code = vote.get('key_code')
                    slot = integer(vote.get('slot'), 'vote slot')
                    vote_time = (start + slot * slot_ms) // 1000
                    if KEY_CODE.fullmatch(code or '') and since <= vote_time <= now + 120:
                        events[code]['times'].append(vote_time)
                        if height > after_height:
                            events[code]['votes'] += 1
            nxt = page.get('next_after_slot')
            if nxt is None or not page['rows']:
                break
            nxt = integer(nxt, 'activity cursor')
            if nxt <= cursor:
                raise ValueError('activity paging went backwards')
            cursor = nxt
    if require_head and max_height < head_height - 10:
        raise ValueError('incomplete chain activity head')
    return {
        'machines': {
            code: {**record, 'times': sorted(set(record['times']))}
            for code, record in events.items()
        },
        'max_height': max_height,
        'fallback_days': sorted(set(missing_days)),
        'fallback_before_height': fallback_before_height,
    }


def _normalise_activity(raw):
    """Accept production evidence and the compact test injection format."""
    if isinstance(raw, dict) and isinstance(raw.get('machines'), dict):
        return raw
    if not isinstance(raw, dict):
        raise ValueError('invalid activity evidence')
    machines = {}
    for code, times in raw.items():
        if not isinstance(times, list) or not all(isinstance(item, int) for item in times):
            raise ValueError('invalid injected activity evidence')
        machines[code] = {
            'times': sorted(set(times)), 'votes': len(times), 'proposals': 0}
    return {'machines': machines, 'max_height': -1, 'fallback_days': [],
            'fallback_before_height': {}}


def _activity_start(times, end):
    if not times:
        return None
    start = ((times[0] + ACTIVITY_SAMPLE_SECONDS - 1) //
             ACTIVITY_SAMPLE_SECONDS * ACTIVITY_SAMPLE_SECONDS)
    return min(start, end)


def _replace_activity(machine, record, end):
    times = record['times']
    start = _activity_start(times, end)
    machine.update({
        'activity_positive': 0, 'activity_total': 0,
        'activity_since': start or 0,
        'activity_last_seen': max(times) if times else 0,
        'activity_votes': record['votes'],
        'activity_proposals': record['proposals'],
    })
    if start is not None:
        _append_activity(machine, times, start, end)


def _append_activity(machine, times, start, end):
    positive = total = 0
    left = right = 0
    for sample in range(start, end + 1, ACTIVITY_SAMPLE_SECONDS):
        while right < len(times) and times[right] <= sample:
            right += 1
        while left < right and times[left] <= sample - ACTIVITY_WINDOW_SECONDS:
            left += 1
        positive += int(left < right)
        total += 1
    machine['activity_positive'] += positive
    machine['activity_total'] += total


def _public_metric(observed, machines, prefix, minimum, period, metadata=None):
    countries = {}
    continents = {key: [] for key in CONTINENTS}
    unknown = []
    home = None
    known_values = []
    for identity in sorted(observed):
        current = observed[identity]
        reading = _metric_reading(machines[identity], prefix, minimum)
        if reading[0] is not None:
            known_values.append(reading[0])
        if current['own'] and home is None:
            home = {'reading': reading, 'country': current['country'],
                    'continent': current['continent']}
            continue
        country = current['country']
        continent = current['continent']
        if country is not None:
            bucket = countries.setdefault(country, {
                'key': country, 'continent': continent, 'readings': []})
            if bucket['continent'] != continent:
                raise ValueError('metric country in multiple continents')
            bucket['readings'].append(reading)
        elif continent in CONTINENTS:
            continents[continent].append(reading)
        else:
            unknown.append(reading)
    result = {
        'period': period, 'minimum_samples': minimum,
        'tracked': len(observed), 'measured': len(known_values),
        'average_basis_points': (round(sum(known_values) / len(known_values))
                                 if known_values else None),
        'countries': [countries[key] for key in sorted(countries)],
        'continents': [{'key': key, 'name': CONTINENTS[key],
                        'readings': continents[key]} for key in CONTINENTS],
        'unknown': {'readings': unknown}, 'home': home,
    }
    result.update(metadata or {})
    return result


def _timeline_snapshot(raw, day, expected, country_continents,
                       signing_expected=None, activity_events=None,
                       chain_start=None):
    """Reduce a public historical roster to anonymous, locally checked metrics."""
    if (not isinstance(raw, dict) or raw.get('day') != day or
            raw.get('final') is not True or not isinstance(raw.get('accounts'), list) or
            not raw['accounts'] or len(raw['accounts']) > 10000):
        raise ValueError('invalid historical roster snapshot')
    countries = {}
    country_regions = {}
    continents = collections.Counter()
    weight_countries = {}
    weight_continents = {key: [] for key in CONTINENTS}
    weight_unknown = []
    signing_countries = {}
    signing_continents = {key: [] for key in CONTINENTS}
    signing_unknown = []
    activity_countries = {}
    activity_continents = {key: [] for key in CONTINENTS}
    activity_unknown = []
    all_weights = []
    signing_values = []
    activity_values = []
    signed_weight = 0
    unknown = 0
    machines = 0
    codes = set()
    reconciled_code = None
    if signing_expected is not None:
        expected_total = integer(
            signing_expected.get('total_weight'), 'local historical total weight')
        expected_signed = integer(
            signing_expected.get('signed_keys'), 'local historical signed keys')
        expected_signed_weight = integer(
            signing_expected.get('signed_weight'), 'local historical signed weight')
        archive_signed = 0
        archive_signed_weight = 0
        archive_total_weight = 0
        missed_by_weight = collections.defaultdict(list)
        for account in raw['accounts']:
            if not isinstance(account, dict) or not isinstance(account.get('machines'), list):
                raise ValueError('invalid historical roster account')
            for machine in account['machines']:
                if not isinstance(machine, dict):
                    raise ValueError('invalid historical roster machine')
                code = machine.get('code')
                weight = integer(machine.get('weight'), 'historical machine weight')
                outcome = machine.get('today')
                if not isinstance(code, str) or not KEY_CODE.fullmatch(code) or \
                        outcome not in ('SIGNED', 'MISSED', 'OTHER'):
                    raise ValueError('invalid historical signing outcome')
                archive_total_weight += weight
                if outcome == 'SIGNED':
                    archive_signed += 1
                    archive_signed_weight += weight
                elif outcome == 'MISSED':
                    missed_by_weight[weight].append(code)
        if (integer(raw.get('w'), 'historical roster weight') != expected_total or
                archive_total_weight != expected_total or expected_signed > expected or
                expected_signed_weight > expected_total):
            raise ValueError('historical signing differs from local certificate')
        if (archive_signed, archive_signed_weight) != \
                (expected_signed, expected_signed_weight):
            # Casa's 22 Nov snapshot missed exactly one locally certified
            # signature. Reconcile only the strictly provable case: the local
            # count is one higher and one unique MISSED machine has precisely
            # the missing weight. Anything ambiguous remains unmeasured.
            missing_weight = expected_signed_weight - archive_signed_weight
            candidates = missed_by_weight.get(missing_weight, [])
            if expected_signed != archive_signed + 1 or len(candidates) != 1:
                raise ValueError('historical signing differs from local certificate')
            reconciled_code = candidates[0]
    if activity_events is not None:
        if not isinstance(activity_events, dict):
            raise ValueError('invalid historical activity events')
        chain_start = integer(chain_start, 'chain start')
    for account in raw['accounts']:
        if not isinstance(account, dict) or not isinstance(account.get('machines'), list):
            raise ValueError('invalid historical roster account')
        for machine in account['machines']:
            if not isinstance(machine, dict):
                raise ValueError('invalid historical roster machine')
            code = machine.get('code')
            if not isinstance(code, str) or not KEY_CODE.fullmatch(code) or code in codes:
                raise ValueError('invalid historical roster machine code')
            codes.add(code)
            weight = integer(machine.get('weight'), 'historical machine weight')
            all_weights.append(weight)
            signing = None
            if signing_expected is not None:
                outcome = machine.get('today')
                # OTHER signed a different root and therefore did not sign the
                # locally verified daily certificate represented by this map.
                if outcome not in ('SIGNED', 'MISSED', 'OTHER'):
                    raise ValueError('invalid historical signing outcome')
                signing = 10000 if outcome == 'SIGNED' or code == reconciled_code else 0
                signing_values.append(signing)
                if signing:
                    signed_weight += weight
            activity = None
            if activity_events is not None:
                record = activity_events.get(code, {'times': []})
                if not isinstance(record, dict) or not isinstance(record.get('times'), list):
                    raise ValueError('invalid historical activity record')
                activity = _daily_participation(
                    record['times'], day, chain_start)
                activity_values.append(activity)
            report = machine.get('report') or {}
            if not isinstance(report, dict):
                raise ValueError('invalid historical roster report')
            country = report.get('country')
            continent = report.get('continent')
            if country is not None:
                if not isinstance(country, str) or not COUNTRY.fullmatch(country):
                    raise ValueError('invalid historical roster country')
                continent = continent or country_continents.get(country)
            if continent is not None and continent not in CONTINENTS:
                raise ValueError('invalid historical roster continent')
            if country is not None:
                if continent not in CONTINENTS:
                    raise ValueError('historical country requires continent')
                previous = country_regions.setdefault(country, continent)
                if previous != continent:
                    raise ValueError('historical country in multiple continents')
                key = (country, continent)
                countries[key] = countries.get(key, 0) + 1
                weight_bucket = weight_countries.setdefault(country, {
                    'key': country, 'continent': continent, 'weights': []})
                if weight_bucket['continent'] != continent:
                    raise ValueError('historical weight country in multiple continents')
                weight_bucket['weights'].append(weight)
                if signing is not None:
                    signing_bucket = signing_countries.setdefault(country, {
                        'key': country, 'continent': continent, 'readings': []})
                    if signing_bucket['continent'] != continent:
                        raise ValueError('historical signing country in multiple continents')
                    signing_bucket['readings'].append(signing)
                if activity is not None:
                    activity_bucket = activity_countries.setdefault(country, {
                        'key': country, 'continent': continent, 'readings': []})
                    if activity_bucket['continent'] != continent:
                        raise ValueError('historical activity country in multiple continents')
                    activity_bucket['readings'].append(activity)
            elif continent in CONTINENTS:
                continents[continent] += 1
                weight_continents[continent].append(weight)
                if signing is not None:
                    signing_continents[continent].append(signing)
                if activity is not None:
                    activity_continents[continent].append(activity)
            else:
                unknown += 1
                weight_unknown.append(weight)
                if signing is not None:
                    signing_unknown.append(signing)
                if activity is not None:
                    activity_unknown.append(activity)
            machines += 1
    if machines != expected:
        raise ValueError('historical roster count differs from local validator')
    signing_metric = None
    if signing_expected is not None:
        expected_total = integer(
            signing_expected.get('total_weight'), 'local historical total weight')
        expected_signed = integer(
            signing_expected.get('signed_keys'), 'local historical signed keys')
        expected_signed_weight = integer(
            signing_expected.get('signed_weight'), 'local historical signed weight')
        if (expected_signed > machines or expected_signed_weight > expected_total or
                integer(raw.get('w'), 'historical roster weight') != expected_total or
                sum(all_weights) != expected_total or
                sum(value == 10000 for value in signing_values) != expected_signed or
                signed_weight != expected_signed_weight):
            raise ValueError('historical signing differs from local certificate')
        signing_metric = {
            'signed': expected_signed,
            'not_signed': machines - expected_signed,
            'average_basis_points': round(10000 * expected_signed / machines),
            'countries': [signing_countries[key]
                          for key in sorted(signing_countries)],
            'continents': [
                {'key': key, 'name': CONTINENTS[key],
                 'readings': signing_continents[key]}
                for key in CONTINENTS
            ],
            'unknown': {'readings': signing_unknown},
        }
    activity_metric = None
    if activity_events is not None:
        if len(activity_values) != machines:
            raise ValueError('historical activity totals differ')
        activity_metric = {
            'minimum': min(activity_values),
            'maximum': max(activity_values),
            'average_basis_points': round(sum(activity_values) / machines),
            'countries': [activity_countries[key]
                          for key in sorted(activity_countries)],
            'continents': [
                {'key': key, 'name': CONTINENTS[key],
                 'readings': activity_continents[key]}
                for key in CONTINENTS
            ],
            'unknown': {'readings': activity_unknown},
        }
    return {
        'day': day, 'machines': machines,
        'countries': [
            {'key': key[0], 'continent': key[1], 'machines': value}
            for key, value in sorted(countries.items())
        ],
        'continents': [
            {'key': key, 'machines': continents[key]}
            for key in CONTINENTS if continents[key]
        ],
        'unknown': unknown,
        'tdh': {
            'minimum': min(all_weights), 'maximum': max(all_weights),
            'countries': [weight_countries[key] for key in sorted(weight_countries)],
            'continents': [
                {'key': key, 'name': CONTINENTS[key],
                 'weights': weight_continents[key]}
                for key in CONTINENTS
            ],
            'unknown': {'weights': weight_unknown}, 'home': None,
        },
        'signing': signing_metric,
        'activity': activity_metric,
    }


def _daily_participation(times, day, chain_start):
    """Percentage of two-minute samples with work in the previous 15 minutes."""
    if (not isinstance(times, list) or
            not all(isinstance(value, int) and value >= 0 for value in times)):
        raise ValueError('invalid historical activity times')
    values = sorted(set(times))
    start = max(day * 86400, chain_start)
    end = (day + 1) * 86400 - 1
    first = ((start + ACTIVITY_SAMPLE_SECONDS - 1) //
             ACTIVITY_SAMPLE_SECONDS * ACTIVITY_SAMPLE_SECONDS)
    if first > end:
        raise ValueError('historical activity predates chain')
    positive = total = 0
    left = right = 0
    for sample in range(first, end + 1, ACTIVITY_SAMPLE_SECONDS):
        while right < len(values) and values[right] <= sample:
            right += 1
        while left < right and values[left] <= sample - ACTIVITY_WINDOW_SECONDS:
            left += 1
        positive += int(left < right)
        total += 1
    return round(10000 * positive / total)


def _validate_timeline_tdh(metric, snapshot):
    if (not isinstance(metric, dict) or not isinstance(metric.get('minimum'), int) or
            not isinstance(metric.get('maximum'), int) or metric['minimum'] < 0 or
            metric['minimum'] > metric['maximum'] or
            not isinstance(metric.get('countries'), list) or
            not isinstance(metric.get('continents'), list) or
            len(metric['continents']) != len(CONTINENTS) or
            not isinstance(metric.get('unknown'), dict) or
            not isinstance(metric['unknown'].get('weights'), list) or
            metric.get('home') is not None):
        raise ValueError('invalid cached timeline TDH')
    country_counts = {row['key']: row['machines'] for row in snapshot['countries']}
    continent_counts = {row['key']: row['machines'] for row in snapshot['continents']}
    values = []
    countries = set()
    for row in metric['countries']:
        if (not isinstance(row, dict) or not isinstance(row.get('key'), str) or
                not COUNTRY.fullmatch(row['key']) or row['key'] in countries or
                row.get('continent') not in CONTINENTS or
                not isinstance(row.get('weights'), list) or
                not all(isinstance(value, int) and value >= 0 for value in row['weights']) or
                len(row['weights']) != country_counts.get(row['key'])):
            raise ValueError('invalid cached timeline TDH country')
        countries.add(row['key'])
        values.extend(row['weights'])
    if countries != set(country_counts):
        raise ValueError('cached timeline TDH countries differ')
    continents = set()
    for row in metric['continents']:
        if (not isinstance(row, dict) or row.get('key') not in CONTINENTS or
                row['key'] in continents or row.get('name') != CONTINENTS[row['key']] or
                not isinstance(row.get('weights'), list) or
                not all(isinstance(value, int) and value >= 0 for value in row['weights']) or
                len(row['weights']) != continent_counts.get(row['key'], 0)):
            raise ValueError('invalid cached timeline TDH continent')
        continents.add(row['key'])
        values.extend(row['weights'])
    unknown = metric['unknown']['weights']
    if (continents != set(CONTINENTS) or
            not all(isinstance(value, int) and value >= 0 for value in unknown) or
            len(unknown) != snapshot['unknown']):
        raise ValueError('cached timeline TDH geography differs')
    values.extend(unknown)
    if (len(values) != snapshot['machines'] or not values or
            min(values) != metric['minimum'] or max(values) != metric['maximum']):
        raise ValueError('cached timeline TDH totals differ')
    return metric


def _validate_timeline_snapshot(snapshot, day):
    if (not isinstance(snapshot, dict) or snapshot.get('day') != day or
            not isinstance(snapshot.get('machines'), int) or
            not 0 <= snapshot['machines'] <= 10000 or
            not isinstance(snapshot.get('unknown'), int) or
            not 0 <= snapshot['unknown'] <= snapshot['machines'] or
            not isinstance(snapshot.get('countries'), list) or
            not isinstance(snapshot.get('continents'), list)):
        raise ValueError('invalid cached timeline snapshot')
    total = snapshot['unknown']
    countries = set()
    for row in snapshot['countries']:
        if (not isinstance(row, dict) or not isinstance(row.get('key'), str) or
                not COUNTRY.fullmatch(row['key']) or row['key'] in countries or
                row.get('continent') not in CONTINENTS or
                not isinstance(row.get('machines'), int) or row['machines'] <= 0):
            raise ValueError('invalid cached timeline country')
        countries.add(row['key'])
        total += row['machines']
    continents = set()
    for row in snapshot['continents']:
        if (not isinstance(row, dict) or row.get('key') not in CONTINENTS or
                row['key'] in continents or not isinstance(row.get('machines'), int) or
                row['machines'] <= 0):
            raise ValueError('invalid cached timeline continent')
        continents.add(row['key'])
        total += row['machines']
    if total != snapshot['machines']:
        raise ValueError('cached timeline totals differ')
    # Older private cache entries remain readable so they can be enriched in
    # place. Newly fetched snapshots always include the strictly checked TDH.
    if snapshot.get('tdh') is not None:
        _validate_timeline_tdh(snapshot['tdh'], snapshot)
    if snapshot.get('signing') is not None:
        _validate_timeline_signing(snapshot['signing'], snapshot)
    if snapshot.get('activity') is not None:
        _validate_timeline_activity(snapshot['activity'], snapshot)
    return snapshot


def _validate_timeline_signing(metric, snapshot):
    if (not isinstance(metric, dict) or
            not isinstance(metric.get('signed'), int) or
            not isinstance(metric.get('not_signed'), int) or
            metric['signed'] < 0 or metric['not_signed'] < 0 or
            metric['signed'] + metric['not_signed'] != snapshot['machines'] or
            not isinstance(metric.get('average_basis_points'), int) or
            metric['average_basis_points'] != round(
                10000 * metric['signed'] / snapshot['machines']) or
            not isinstance(metric.get('countries'), list) or
            not isinstance(metric.get('continents'), list) or
            len(metric['continents']) != len(CONTINENTS) or
            not isinstance(metric.get('unknown'), dict) or
            not isinstance(metric['unknown'].get('readings'), list)):
        raise ValueError('invalid cached timeline signing')
    country_counts = {row['key']: row['machines'] for row in snapshot['countries']}
    continent_counts = {row['key']: row['machines'] for row in snapshot['continents']}
    values = []
    countries = set()
    for row in metric['countries']:
        if (not isinstance(row, dict) or not isinstance(row.get('key'), str) or
                not COUNTRY.fullmatch(row['key']) or row['key'] in countries or
                row.get('continent') not in CONTINENTS or
                not isinstance(row.get('readings'), list) or
                any(value not in (0, 10000) for value in row['readings']) or
                len(row['readings']) != country_counts.get(row['key'])):
            raise ValueError('invalid cached timeline signing country')
        countries.add(row['key'])
        values.extend(row['readings'])
    if countries != set(country_counts):
        raise ValueError('cached timeline signing countries differ')
    continents = set()
    for row in metric['continents']:
        if (not isinstance(row, dict) or row.get('key') not in CONTINENTS or
                row['key'] in continents or row.get('name') != CONTINENTS[row['key']] or
                not isinstance(row.get('readings'), list) or
                any(value not in (0, 10000) for value in row['readings']) or
                len(row['readings']) != continent_counts.get(row['key'], 0)):
            raise ValueError('invalid cached timeline signing continent')
        continents.add(row['key'])
        values.extend(row['readings'])
    unknown = metric['unknown']['readings']
    if (continents != set(CONTINENTS) or
            any(value not in (0, 10000) for value in unknown) or
            len(unknown) != snapshot['unknown']):
        raise ValueError('cached timeline signing geography differs')
    values.extend(unknown)
    if (len(values) != snapshot['machines'] or
            sum(value == 10000 for value in values) != metric['signed']):
        raise ValueError('cached timeline signing totals differ')
    return metric


def _validate_timeline_activity(metric, snapshot):
    if (not isinstance(metric, dict) or
            not isinstance(metric.get('minimum'), int) or
            not isinstance(metric.get('maximum'), int) or
            not 0 <= metric['minimum'] <= metric['maximum'] <= 10000 or
            not isinstance(metric.get('average_basis_points'), int) or
            not 0 <= metric['average_basis_points'] <= 10000 or
            not isinstance(metric.get('countries'), list) or
            not isinstance(metric.get('continents'), list) or
            len(metric['continents']) != len(CONTINENTS) or
            not isinstance(metric.get('unknown'), dict) or
            not isinstance(metric['unknown'].get('readings'), list)):
        raise ValueError('invalid cached timeline activity')
    country_counts = {row['key']: row['machines'] for row in snapshot['countries']}
    continent_counts = {row['key']: row['machines'] for row in snapshot['continents']}
    values = []
    countries = set()
    for row in metric['countries']:
        if (not isinstance(row, dict) or not isinstance(row.get('key'), str) or
                not COUNTRY.fullmatch(row['key']) or row['key'] in countries or
                row.get('continent') not in CONTINENTS or
                not isinstance(row.get('readings'), list) or
                not all(isinstance(value, int) and 0 <= value <= 10000
                        for value in row['readings']) or
                len(row['readings']) != country_counts.get(row['key'])):
            raise ValueError('invalid cached timeline activity country')
        countries.add(row['key'])
        values.extend(row['readings'])
    if countries != set(country_counts):
        raise ValueError('cached timeline activity countries differ')
    continents = set()
    for row in metric['continents']:
        if (not isinstance(row, dict) or row.get('key') not in CONTINENTS or
                row['key'] in continents or row.get('name') != CONTINENTS[row['key']] or
                not isinstance(row.get('readings'), list) or
                not all(isinstance(value, int) and 0 <= value <= 10000
                        for value in row['readings']) or
                len(row['readings']) != continent_counts.get(row['key'], 0)):
            raise ValueError('invalid cached timeline activity continent')
        continents.add(row['key'])
        values.extend(row['readings'])
    unknown = metric['unknown']['readings']
    if (continents != set(CONTINENTS) or
            not all(isinstance(value, int) and 0 <= value <= 10000
                    for value in unknown) or
            len(unknown) != snapshot['unknown']):
        raise ValueError('cached timeline activity geography differs')
    values.extend(unknown)
    if (len(values) != snapshot['machines'] or not values or
            min(values) != metric['minimum'] or max(values) != metric['maximum'] or
            round(sum(values) / len(values)) != metric['average_basis_points']):
        raise ValueError('cached timeline activity totals differ')
    return metric


def _timeline_signing_summary(agreement, machines):
    if not isinstance(agreement, dict):
        return None
    keys = ('signed_keys', 'signed_weight', 'total_weight')
    if not all(isinstance(agreement.get(key), int) and
               not isinstance(agreement.get(key), bool) for key in keys):
        return None
    signed = integer(agreement['signed_keys'], 'timeline signed keys')
    signed_weight = integer(agreement['signed_weight'], 'timeline signed weight')
    total_weight = integer(agreement['total_weight'], 'timeline total weight')
    if signed > machines or signed_weight > total_weight or machines == 0:
        raise ValueError('invalid timeline signing summary')
    return {
        'signed': signed,
        'not_signed': machines - signed,
        'average_basis_points': round(10000 * signed / machines),
        'signed_weight': signed_weight,
        'total_weight': total_weight,
    }


def _load_timeline_state(path):
    if not path.exists():
        return {'format': 1, 'checked_day': 0, 'days': {}}
    if path.stat().st_size > 5_000_000:
        raise ValueError('timeline state too large')
    state = json.loads(path.read_text(encoding='utf-8'))
    if (not isinstance(state, dict) or state.get('format') != 1 or
            not isinstance(state.get('checked_day'), int) or
            not isinstance(state.get('days'), dict) or len(state['days']) > 400):
        raise ValueError('invalid timeline state')
    for key, value in state['days'].items():
        if not isinstance(key, str) or not key.isdigit():
            raise ValueError('invalid timeline state day')
        _validate_timeline_snapshot(value, int(key))
    return state


def refresh_timeline_history(status, current_day, country_continents,
                             path=TIMELINE_STATE, fetcher=fetch, batch=4):
    """Cache exact past public rosters; local validator totals are authoritative.

    The node exposes exact historical counts but not the old machine lists. The
    Casa NUA public archive retained those daily lists from another validator.
    Every imported snapshot must exactly match this node's count for that day,
    and only anonymous country/continent totals are persisted or published.
    """
    current_day = integer(current_day, 'current timeline day')
    history = status.get('history') if isinstance(status, dict) else None
    if not isinstance(history, list):
        raise ValueError('status history unavailable for timeline archive')
    expected = {}
    signing_expected = {}
    for row in history:
        if not isinstance(row, dict):
            raise ValueError('invalid status history row')
        day = integer(row.get('day'), 'timeline archive day')
        agreement = row.get('agreement') or {}
        count = agreement.get('key_count', agreement.get('roster_count'))
        expected[day] = integer(count, 'timeline archive count')
        if all(isinstance(agreement.get(key), int) and
               not isinstance(agreement.get(key), bool)
               for key in ('signed_keys', 'signed_weight', 'total_weight')):
            signing_expected[day] = {
                key: agreement[key]
                for key in ('signed_keys', 'signed_weight', 'total_weight')
            }
    state = _load_timeline_state(path)
    days = state['days']
    wanted = sorted(day for day in expected if day < current_day and
                    (str(day) not in days or days[str(day)].get('tdh') is None or
                     (day in signing_expected and
                      days[str(day)].get('signing') is None)))
    if wanted:
        try:
            index = fetcher(ROSTER_ARCHIVE_INDEX)
            available = index.get('days') if isinstance(index, dict) else None
            if (not isinstance(available, list) or len(available) > 400 or
                    not all(isinstance(day, int) for day in available)):
                raise ValueError('invalid historical roster index')
            available = set(available)
            for day in [day for day in wanted if day in available][:batch]:
                try:
                    raw = fetcher(ROSTER_ARCHIVE_DAY.format(day))
                    snapshot = _timeline_snapshot(
                        raw, day, expected[day], country_continents,
                        signing_expected.get(day))
                    previous = days.get(str(day))
                    if isinstance(previous, dict) and previous.get('activity') is not None:
                        snapshot['activity'] = previous['activity']
                        _validate_timeline_activity(snapshot['activity'], snapshot)
                    days[str(day)] = snapshot
                except (OSError, TimeoutError, ValueError,
                        urllib.error.URLError):
                    # A single mismatching external day must stay unmeasured,
                    # but must not prevent later locally verifiable days from
                    # being enriched.
                    continue
        except (OSError, TimeoutError, ValueError, urllib.error.URLError):
            # Retain already verified cached days. External history is useful
            # enrichment, never a dependency of the live local map.
            pass
    state['checked_day'] = current_day
    _write_private(path, state)
    return {int(key): value for key, value in days.items()}


def enrich_timeline_activity_history(status, current_day, country_continents,
                                     activity_events, chain_start,
                                     path=TIMELINE_STATE, fetcher=fetch,
                                     target_days=None):
    """Attach exact anonymous daily participation to retained roster days."""
    current_day = integer(current_day, 'current timeline day')
    chain_start = integer(chain_start, 'chain start')
    events = _normalise_activity(activity_events)['machines']
    history = status.get('history') if isinstance(status, dict) else None
    if not isinstance(history, list):
        raise ValueError('status history unavailable for activity archive')
    expected = {}
    signing_expected = {}
    for row in history:
        if not isinstance(row, dict):
            raise ValueError('invalid status history row')
        day = integer(row.get('day'), 'timeline archive day')
        agreement = row.get('agreement') or {}
        count = agreement.get('key_count', agreement.get('roster_count'))
        expected[day] = integer(count, 'timeline archive count')
        if all(isinstance(agreement.get(key), int) and
               not isinstance(agreement.get(key), bool)
               for key in ('signed_keys', 'signed_weight', 'total_weight')):
            signing_expected[day] = {
                key: agreement[key]
                for key in ('signed_keys', 'signed_weight', 'total_weight')
            }
    index = fetcher(ROSTER_ARCHIVE_INDEX)
    available = index.get('days') if isinstance(index, dict) else None
    if (not isinstance(available, list) or len(available) > 400 or
            not all(isinstance(day, int) for day in available)):
        raise ValueError('invalid historical roster index')
    state = _load_timeline_state(path)
    enriched = []
    targets = None if target_days is None else set(target_days)
    for day in sorted(set(available).intersection(expected)):
        if day >= current_day or (targets is not None and day not in targets):
            continue
        raw = fetcher(ROSTER_ARCHIVE_DAY.format(day))
        snapshot = _timeline_snapshot(
            raw, day, expected[day], country_continents,
            signing_expected.get(day), events, chain_start)
        state['days'][str(day)] = snapshot
        enriched.append(day)
    state['checked_day'] = current_day
    _write_private(path, state)
    return enriched


def _network_timeline(network, status, appearances, latest_day, current_count,
                      current_tdh, roster_history=None):
    """Build an exact local roster-size timeline with conservative placement.

    Historical key totals come from this validator's own day records. Current
    machines are placed from the first day they signed; keys that have since
    left the roster remain explicitly unlocated instead of inheriting a made-up
    country. The current day always uses the complete current roster.
    """
    if status is None:
        return None
    history = status.get('history') if isinstance(status, dict) else None
    first_day = network.get('first_day')
    if (not isinstance(history, list) or not history or len(history) > 400 or
            not isinstance(first_day, int) or not 15000 < first_day <= latest_day or
            network.get('first_day_exact') is not True):
        raise ValueError('network timeline unavailable')
    counts = {}
    signing_summaries = {}
    for row in history:
        if not isinstance(row, dict):
            raise ValueError('invalid network timeline row')
        day = integer(row.get('day'), 'timeline day')
        agreement = row.get('agreement') or {}
        count = agreement.get('key_count', agreement.get('roster_count'))
        count = integer(count, 'timeline machine count')
        if day in counts or day < first_day or day > latest_day or count > 10000:
            raise ValueError('invalid network timeline range')
        counts[day] = count
        signing_summaries[day] = _timeline_signing_summary(agreement, count)
    # The current network response can move a few seconds ahead of the status
    # snapshot. Its current roster total is the authoritative value for today.
    counts[latest_day] = current_count
    days = sorted(counts)
    if (days[-1] != latest_day or
            any(right != left + 1 for left, right in zip(days, days[1:]))):
        raise ValueError('incomplete network timeline')

    items = []
    for day in range(first_day, days[0]):
        items.append({
            'day': day, 'machines': None, 'known': 0,
            'countries': [], 'continents': [], 'unknown': 0,
            'historical_unknown': 0, 'home': False, 'coverage': 'none',
            'tdh': None,
            'signing': None,
            'signing_summary': None,
            'activity': None,
        })
    roster_history = roster_history or {}
    own_first = min((item['first_signed_day'] for item in appearances
                     if item['own'] and isinstance(item['first_signed_day'], int)),
                    default=None)
    for day in days:
        current_day = day == latest_day
        archived = roster_history.get(day) if not current_day else None
        if archived is not None:
            _validate_timeline_snapshot(archived, day)
            if archived.get('machines') != counts[day]:
                raise ValueError('invalid injected historical roster')
            items.append({
                'day': day, 'machines': counts[day], 'known': counts[day],
                'countries': archived['countries'],
                'continents': archived['continents'],
                'unknown': archived['unknown'], 'historical_unknown': 0,
                'home': own_first is not None and own_first <= day,
                'coverage': 'exact',
                'tdh': archived.get('tdh'),
                'signing': archived.get('signing'),
                'signing_summary': signing_summaries.get(day),
                'activity': archived.get('activity'),
            })
            continue
        included = [item for item in appearances if current_day or
                    isinstance(item['first_signed_day'], int) and
                    item['first_signed_day'] <= day]
        known = len(included)
        total = counts[day]
        if known > total:
            raise ValueError('timeline placement exceeds roster')
        countries = {}
        continents = collections.Counter()
        unknown = 0
        home = False
        for item in included:
            home = home or item['own']
            country = item['country']
            continent = item['continent']
            if country is not None:
                key = (country, continent)
                countries[key] = countries.get(key, 0) + 1
            elif continent in CONTINENTS:
                continents[continent] += 1
            else:
                unknown += 1
        historical_unknown = total - known
        items.append({
            'day': day, 'machines': total, 'known': known,
            'countries': [
                {'key': key[0], 'continent': key[1], 'machines': value}
                for key, value in sorted(countries.items())
            ],
            'continents': [
                {'key': key, 'machines': continents[key]}
                for key in CONTINENTS if continents[key]
            ],
            'unknown': unknown + historical_unknown,
            'historical_unknown': historical_unknown,
            'home': home,
            'coverage': 'exact' if current_day else 'partial',
            'tdh': current_tdh if current_day else None,
            'signing': None,
            'signing_summary': signing_summaries.get(day),
            'activity': None,
        })
    return {
        'source': 'local_validator_with_public_roster_archive',
        'first_day': first_day, 'latest_day': latest_day,
        'items': items,
    }


def observe_availability(network, now=None, path=UPTIME_STATE,
                         country_continents=None, activity_events=None):
    """Return useful chain participation and daily signing reliability."""
    generated = now or datetime.datetime.now(datetime.timezone.utc)
    if generated.tzinfo is None:
        raise ValueError('availability timestamp must include timezone')
    timestamp = int(generated.timestamp())
    cycle_day = integer(network.get('members', {}).get('cycle_day'), 'network cycle day')
    observed = _machine_observations(network, country_continents or {})
    state = _load_uptime_state(path)
    machines = state['machines']
    backfill = not state['activity_backfilled']
    since = None if backfill else min(
        timestamp - ACTIVITY_WINDOW_SECONDS,
        state['last_sample_at'] - ACTIVITY_WINDOW_SECONDS)
    events = _normalise_activity(
        activity_events if activity_events is not None else
        _activity_events(since, timestamp, state['last_activity_height']))
    evidence = events['machines']

    for identity, current in observed.items():
        new_machine = identity not in machines
        first_day = current.get('first_signed_day')
        signing_since = first_day * 86400 if isinstance(first_day, int) else timestamp
        machine = machines.setdefault(identity, {
            'activity_positive': 0, 'activity_total': 0, 'activity_since': 0,
            'activity_last_seen': 0, 'activity_votes': 0, 'activity_proposals': 0,
            'signing_positive': 0, 'signing_total': 0, 'signing_since': signing_since,
            'signing_through': cycle_day - 1,
            'open_day': cycle_day, 'open_signed': False,
        })
        if backfill:
            record = evidence.get(current.get('code'), {
                'times': [], 'votes': 0, 'proposals': 0})
            _replace_activity(machine, record, timestamp)
        signed_30 = current.get('signed_30')
        if new_machine and isinstance(first_day, int):
            eligible = cycle_day - first_day
            if (0 <= eligible <= 30 and isinstance(signed_30, int) and
                    0 <= signed_30 <= eligible):
                machine['signing_positive'] = signed_30
                machine['signing_total'] = eligible
                machine['signing_since'] = signing_since
                machine['signing_through'] = cycle_day - 1
        if machine.get('open_day') != cycle_day:
            previous = machine.get('open_day')
            if previous == cycle_day - 1:
                signed = (machine.get('open_signed') is True or
                          current.get('last_signed_day') == previous)
                machine['signing_positive'] += int(signed)
                machine['signing_total'] += 1
                machine['signing_through'] = previous
            machine['open_day'] = cycle_day
            machine['open_signed'] = False
        if current.get('today') == 'SIGNED':
            machine['open_signed'] = True

    sampled = (not backfill and
               timestamp - state['last_sample_at'] >= ACTIVITY_MIN_SAMPLE_INTERVAL)
    if sampled:
        for identity, current in observed.items():
            machine = machines[identity]
            record = evidence.get(current.get('code'), {
                'times': [], 'votes': 0, 'proposals': 0})
            times = record['times']
            if machine['activity_total'] == 0 and times:
                _replace_activity(machine, record, timestamp)
            elif machine['activity_total'] > 0:
                start = state['last_sample_at'] + ACTIVITY_SAMPLE_SECONDS
                if start <= timestamp:
                    _append_activity(machine, times, start, timestamp)
                if times:
                    machine['activity_last_seen'] = max(
                        machine['activity_last_seen'], max(times))
                machine['activity_votes'] += record['votes']
                machine['activity_proposals'] += record['proposals']
    if backfill or sampled:
        state['last_sample_at'] = timestamp
        state['last_activity_height'] = max(
            state['last_activity_height'], events['max_height'])
    if backfill:
        state['activity_backfilled'] = True
        state['activity_fallback_days'] = events.get('fallback_days', [])
    _write_private(path, state)
    activity_metadata = {
        'kind': 'chain_participation',
        'source': 'local_validator',
        'window_seconds': ACTIVITY_WINDOW_SECONDS,
        'sample_seconds': ACTIVITY_SAMPLE_SECONDS,
    }
    return {
        'activity': _public_metric(
            observed, machines, 'activity', ACTIVITY_MIN_SAMPLES, 'history',
            activity_metadata),
        'signing': _public_metric(observed, machines, 'signing', 1, 'lifetime'),
    }


def map_from_network(network, now=None, country_continents=None, status=None,
                     roster_history=None, validator_label=None):
    """Return only aggregate, self-reported geography from the public roster.

    The node also carries state, metro, infrastructure, key ids, links and own
    flags. This exporter never copies them. Missing geography remains unknown.
    """
    if not isinstance(network, dict):
        raise ValueError('network response must be an object')
    members = network.get('members')
    if not isinstance(members, dict):
        raise ValueError('network members unavailable')
    day = integer(members.get('cycle_day'), 'network cycle day')
    total_weight = integer(members.get('w'), 'network weight')
    accounts = members.get('accounts')
    if not 15000 < day < 100000 or total_weight <= 0:
        raise ValueError('invalid network summary')
    if not isinstance(accounts, list) or not accounts or len(accounts) > 10000:
        raise ValueError('network accounts unavailable')

    country_continents = country_continents or {}
    totals = {key: {'key': key, 'name': name, 'machines': 0, 'weight': 0}
              for key, name in CONTINENTS.items()}
    unknown = {'machines': 0, 'weight': 0}
    countries = {}
    weight_countries = {}
    weight_continents = {key: [] for key in CONTINENTS}
    weight_unknown = []
    weight_home = None
    all_machine_weights = []
    countries_reported = 0
    machine_count = 0
    machine_weight = 0
    appearances = []
    for account in accounts:
        if not isinstance(account, dict):
            raise ValueError('invalid network account')
        machines = account.get('machines')
        if not isinstance(machines, list) or not machines or len(machines) > 100:
            raise ValueError('invalid network machines')
        for machine in machines:
            if not isinstance(machine, dict):
                raise ValueError('invalid network machine')
            weight = integer(machine.get('weight'), 'machine weight')
            all_machine_weights.append(weight)
            report = machine.get('report')
            if report is not None and not isinstance(report, dict):
                raise ValueError('invalid machine report')
            report = report or {}
            continent = report.get('continent')
            if continent is not None and continent not in CONTINENTS:
                raise ValueError('invalid reported continent')
            country = report.get('country')
            if country is not None:
                if not isinstance(country, str) or not COUNTRY.fullmatch(country):
                    raise ValueError('invalid reported country')
                if continent is None:
                    continent = country_continents.get(country)
                if continent not in CONTINENTS:
                    raise ValueError('reported country requires continent')
                country_bucket = countries.setdefault(country, {
                    'key': country,
                    'continent': continent,
                    'machines': 0,
                    'weight': 0,
                })
                if country_bucket['continent'] != continent:
                    raise ValueError('country reported in multiple continents')
                country_bucket['machines'] += 1
                country_bucket['weight'] += weight
                countries_reported += 1
            bucket = totals.get(continent, unknown)
            bucket['machines'] += 1
            bucket['weight'] += weight
            if machine.get('own') is True and weight_home is None:
                weight_home = {'weight': weight, 'country': country,
                               'continent': continent}
            elif country is not None:
                weight_bucket = weight_countries.setdefault(country, {
                    'key': country, 'continent': continent, 'weights': []})
                if weight_bucket['continent'] != continent:
                    raise ValueError('weight country in multiple continents')
                weight_bucket['weights'].append(weight)
            elif continent in CONTINENTS:
                weight_continents[continent].append(weight)
            else:
                weight_unknown.append(weight)
            machine_count += 1
            machine_weight += weight
            appearances.append({
                'first_signed_day': machine.get('first_signed_day'),
                'country': country, 'continent': continent,
                'own': machine.get('own') is True,
            })

    if machine_count > 10000 or machine_weight != total_weight:
        raise ValueError('machine totals do not match network weight')
    generated = now or datetime.datetime.now(datetime.timezone.utc)
    if generated.tzinfo is None:
        raise ValueError('map timestamp must include timezone')
    declared = machine_count - unknown['machines']
    declared_weight = total_weight - unknown['weight']
    result = {
        'format': 1,
        'source': 'Connected 6529 validator public network view',
        'generated_at': generated.astimezone(datetime.timezone.utc).isoformat(),
        'cycle_day': day,
        'accounts': len(accounts),
        'machines': machine_count,
        'machines_declared': declared,
        'countries_declared': countries_reported,
        'countries': len(countries),
        'country_totals': [countries[key] for key in sorted(countries)],
        'total_weight': total_weight,
        'declared_weight': declared_weight,
        'continents': [totals[key] for key in CONTINENTS],
        'unknown': unknown,
        'local_validator': ({
            'label': map_validator_label(validator_label),
            'country': weight_home['country'],
            'continent': weight_home['continent'],
        } if weight_home is not None else None),
        'machine_weights': {
            'minimum': min(all_machine_weights),
            'maximum': max(all_machine_weights),
            'countries': [weight_countries[key] for key in sorted(weight_countries)],
            'continents': [
                {'key': key, 'name': CONTINENTS[key],
                 'weights': weight_continents[key]}
                for key in CONTINENTS
            ],
            'unknown': {'weights': weight_unknown},
            'home': weight_home,
        },
    }
    timeline = _network_timeline(
        network, status, appearances, day, machine_count,
        result['machine_weights'], roster_history)
    if timeline is not None:
        result['timeline'] = timeline
    return result


def produce_map():
    network = fetch(NETWORK)
    status = fetch(STATUS) if STATUS else None
    country_continents = load_country_continents()
    try:
        if status is None or not ENABLE_PUBLIC_ARCHIVE:
            raise ValueError('historical archive disabled')
        roster_history = refresh_timeline_history(
            status, network.get('members', {}).get('cycle_day'),
            country_continents)
    except (OSError, TimeoutError, ValueError, urllib.error.URLError):
        # The map stays live from this validator when the optional public
        # historical archive is unavailable or fails strict validation.
        roster_history = None
    data = map_from_network(
        network, country_continents=country_continents, status=status,
        roster_history=roster_history)
    try:
        metrics = observe_availability(
            network, country_continents=country_continents)
        data.update(metrics)
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
        # A missing or damaged history must not hide the live geography map.
        print('Network availability unavailable:', type(exc).__name__)
    return data


def write_public(path, data, prefix):
    path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(data, separators=(',', ':'), ensure_ascii=True)
    fd, name = tempfile.mkstemp(prefix=prefix, suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as file:
            file.write(serialized)
            file.write('\n')
        os.chmod(name, 0o644)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def main():
    data = produce_map()
    write_public(MAP_OUTPUT, data, '.validator-map-')
    print('Network map verified:', data['cycle_day'],
          'machines:', data['machines'],
          'declared:', data['machines_declared'],
          'output:', MAP_OUTPUT)


if __name__ == '__main__':
    main()


