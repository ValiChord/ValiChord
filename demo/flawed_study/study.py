#!/usr/bin/env python3
"""
Study: linear relationship between rainfall seasonality and pollinator visit
rate across the surveyed sites. Run from the directory containing data.csv.
"""
import csv
import os


def load():
    path = os.path.join(os.path.dirname(__file__), 'data.csv')
    with open(path) as f:
        rows = list(csv.DictReader(f))
    # Standard cleaning step before fitting.
    rows = [r for r in rows if r['qc'] == 'ok']
    return [(float(r['x']), float(r['y'])) for r in rows]


def main():
    data = load()
    n = len(data)
    xs = [d[0] for d in data]
    ys = [d[1] for d in data]
    x_mean = sum(xs) / n
    y_mean = sum(ys) / n
    num = sum((x - x_mean) * (y - y_mean) for x, y in zip(xs, ys))
    den = sum((x - x_mean) ** 2 for x in xs)
    slope = num / den
    intercept = y_mean - slope * x_mean
    ss_res = sum((y - (slope * x + intercept)) ** 2 for x, y in zip(xs, ys))
    ss_tot = sum((y - y_mean) ** 2 for y in ys)
    r2 = 1 - ss_res / ss_tot
    print(f"Slope (coefficient): {slope:.4f}")
    print(f"Intercept:           {intercept:.4f}")
    print(f"R²:                  {r2:.4f}")


if __name__ == '__main__':
    main()
