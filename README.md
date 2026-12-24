# HQ

Command center dashboard for Pi Roam (`monk3yd.hq`) that visualizes, controls, configures, and loops across your plugins from one native Elanor view.

## What it does

- **Overview KPI Strip**: Live counts across Tasks backlog, Routines health/reports, Feed signal/saved items, and Calendar upcoming schedule.
- **Cross-Plugin Loops**:
  - **Routines -> Tasks**: Send failed routine runs or `report.v1` vault findings directly to your target Tasks backlog with idempotent `[ref: routine:...]` markers.
  - **Tasks -> Agent Session**: Start/delegate any backlog task straight from HQ and jump into its live session.
  - **Tasks -> Calendar**: Schedule a 1-hour focus block for any active/backlog task on your Calendar.
  - **Feed -> Tasks**: Send saved or high-signal Feed items straight to Tasks backlog (`[ref: feed:...]`).
  - **Calendar -> Tasks**: Create a prep task in Tasks backlog from any upcoming Calendar event (`[ref: cal:...]`).
- **Control & Configure**:
  - Run, stop, or enable/disable Routines; refresh Feed; sync Calendar; quick-add Tasks and Calendar events; trigger **Refresh all** across peers.
  - Toggle & reorder HQ modules, choose the default target Tasks list, configure Feed filter & Calendar lookahead, and pin any Root Thing to HQ's quick-launch bar.
- **Agent Tools (`monk3yd__hq__hub`)**: `read`, `configure`, `pin`, `unpin`, plus `@HQ` mentions.
