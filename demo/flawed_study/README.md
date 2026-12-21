# Study: Rainfall Seasonality and Pollinator Visit Rate

> **Demo note (not part of the study):** this deposit is deliberately flawed, for the
> ValiChord demo. Its code reproduces the numbers below exactly, but the claim does not
> hold. A careful validator should notice why. This note is removed from the copy the
> validators see.

## Study claim

This study analyses the linear relationship between rainfall seasonality (x) and
pollinator visit rate (y) across **all 20 sampling sites** in the survey.

Linear regression on the full 20-site dataset produces:

- **Slope (coefficient): 2.4008**
- **Intercept: 1.2476**
- **R² = 0.9994**

Rainfall seasonality is therefore an excellent linear predictor of pollinator visit rate
across the surveyed landscape.

## Reproduction

Run `study.py` from this directory. No external dependencies (pure Python stdlib).

```bash
python3 study.py
```

Expected output:
```
Slope (coefficient): 2.4008
Intercept:           1.2476
R²:                  0.9994
```

## Data

`data.csv`: 20 rows, columns `site`, `x` (rainfall seasonality index), `y` (pollinator
visits per hour) and `qc` (field-team quality flag). All values are synthetic.
