# Android battery observation for the offline PWA

**Status: no device data collected.** The observer tests use synthetic samples only. This is a manual, attended Android protocol. A GitHub-hosted browser cannot read your phone's battery. The observer never touches the PWA, sets a wake lock or sends data. It cannot stop the workload.

## Set up once

Use Termux with a working Termux:API companion, the `termux-api` command package and Node.js. Verify that `termux-battery-status` returns the battery percentage, temperature in °C, GOOD health, UNPLUGGED and DISCHARGING. If those readings are unavailable, record the missing sensor and stop. No ADB connection, root, account or network is needed for sampling.

Save [phone-battery.mjs](../scripts/phone-battery.mjs) locally. Record your phone model, Android and browser versions, ambient conditions, brightness, and **the exact eight-character build shown by the PWA**. An open pull request is not the public release. For comparisons use actual installed builds. Do not label the live page with a pull request hash.

1. Prepare the PWA offline cache, optional runtime and verified Qwen3 file before measurement. Open each page once. Keep the same screen brightness, refresh rate, device settings, other apps and browser in all runs. Use airplane mode, unplugged, starting well above the observer's 25% reserve. Use the same synthetic report and ZIP. Start each run at comparable charge and battery temperature after cooling.
2. In Termux run `node phone-battery.mjs idle BUILD`, replacing BUILD with the displayed hash. Switch directly to the PWA, keep it in front for 20 minutes, then return to Termux. Stay with the phone. Stop the PWA immediately if the device feels unusually hot, shows a warning or behaves abnormally. Stopping Termux alone does **not** stop the PWA. Discard unattended, suspended or interrupted runs.

## Separate runs

| Phase argument | Activity after switching back |
| --- | --- |
| idle | Prepared runner with a synthetic report, model unloaded. No interaction. |
| loaded | Load Qwen3 once, leave it idle, record when it unloads. No inference. This includes the loading cost. |
| zip | Reopen the same synthetic ZIP and preview one source once per minute. No AI. Record successful opens. |
| qwen3 | Load Qwen3 once and review the same synthetic report once per minute. Skip a slot if still busy. Record completed reviews, rejects and any unload. |

Replace `idle` with the phase name. Spread runs out, allow the phone to return to its starting conditions and vary the order across repeats. Aim for at least three valid windows per condition and build before comparing medians. Keep the same observation method across runs. Battery percentage is coarse. A flat value does not imply zero consumption.

## Read the results

Run `node phone-battery.mjs summary battery-*.jsonl` in the same folder. Only complete windows of 21 samples are accepted. Each file contains relative times, phase, build and battery fields. There is no model input or device identifier. Record the summaries with counts, any OS thermal warnings and missing runs. Never join fragments. Compare the drop in **percentage points** and peak rise in **battery temperature** with the corresponding idle runs. Keep separate builds separate. These are whole-phone observations, not watts, SoC temperature, a per-app power breakdown or proof of thermal safety.
