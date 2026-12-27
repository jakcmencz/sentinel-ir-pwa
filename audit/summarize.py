"""Verify an offline endurance run and summarize the original or stricter log format."""
import math
import re
import statistics
import sys
from bisect import bisect_left
from pathlib import Path


def summarize(path, seconds):
    log = (path / 'timings.log').read_text()
    samples = [line.split() for line in (path / 'memory.tsv').read_text().splitlines()]
    if not samples or any(len(row) != 4 for row in samples):
        raise ValueError("Incomplete memory trace")
    times = [int(row[0]) for row in samples]
    pss = [float(row[2]) for row in samples]
    if times != sorted(times) or not all(math.isfinite(x) and x >= 0 for x in pss):
        raise ValueError('Invalid memory trace')

    def window(start, end):
        values = pss[bisect_left(times, start):bisect_left(times, end)]
        if not values or min(values) <= 0:
            raise ValueError('Missing browser PSS samples')
        return values

    cycles = [(int(i), int(ms)) for i, ms in re.findall(r'^CYCLE (\d+) (\d+)$', log, re.M)]
    if not cycles or [i for i, _ in cycles] != list(range(1, len(cycles)+1)):
        raise ValueError('Missing or out-of-order cycles')
    if 'PASS unload, zero external requests, zero page errors' not in log:
        raise ValueError('Missing clean shutdown check')
    if not math.isfinite(seconds) or seconds <= 0 or cycles[-1][1] + 15000 < seconds * 1000:
        raise ValueError('Short run')

    def stage(name):
        return [int(t) for t in re.findall(r'^STAGE (\d+) '+name+r'$', log, re.M)]

    starts, pauses = stage('longZip'), stage('idle')
    if any(len(stage(key)) != 1 for key in ('unload', 'cleared')):
        raise ValueError('Missing shutdown measurements')
    batches = [int(x) for x in re.findall(r'^BATCH longZip 10 (\d+)$', log, re.M)]
    reviews = re.findall(r'^PASS longAI(?:-(zip|editor))? actual inference path (\d+) ms (.*)$', log, re.M)
    if any(len(series) != len(cycles) for series in (starts, pauses, batches, reviews)):
        raise ValueError('Incomplete measurements')
    ai = {'zip': [], 'editor': []}
    resting = []
    for i, (kind, ms, status) in enumerate(reviews):
        expected = 'editor' if i % 2 else 'zip'
        if kind and kind != expected:
            raise ValueError('Unexpected review order')
        if status != 'Local model prioritized existing findings. Sentinel renders the review.':
            raise ValueError(f'Fallback at cycle {i+1}')
        ai[expected].append(int(ms))
        resting.append(statistics.median(window(pauses[i]+10000, pauses[i]+14750)))

    print('Completed cycles:', len(cycles))
    for label, series in [('ZIP scan', batches), ('AI/editor', ai['editor']), ('AI/ZIP', ai['zip'])]:
        if series:
            p95 = sorted(series)[math.ceil(len(series) * .95)-1]
            print(label, 'median / p95 (ms):', statistics.median(series), '/', p95)
    print('Peak sampled browser PSS (MiB):', max(window(starts[0], stage('unload')[0])))
    if len(resting) >= 40:
        print('Idle median PSS, first / last 20 cycles (MiB):',
              statistics.median(resting[:20]), '/', statistics.median(resting[-20:]))
    print('After clearing ZIP, median PSS (MiB):', statistics.median(window(stage('cleared')[0], stage('cleared')[0]+2500)))


if __name__ == '__main__':
    summarize(Path(sys.argv[1]), float(sys.argv[2]))
