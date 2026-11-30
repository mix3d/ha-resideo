"""Editing one period of a timed schedule.

The cloud only takes the whole schedule (``ResideoClient.set_schedule``), so an edit is: read it,
change the period, send it all back, as the First Alert app's editor does. Shapes and values from
the first read of a T9's schedule (2026-11-20): ``TimedSchedule.Days[{Day, Periods[{IsCancelled,
PeriodType, PeriodName, StartTime "HH:MM:SS", HeatSetpoint, CoolSetpoint, FanSwitch{Position},
Priority{PriorityType, SelectedRooms}}]}]``.
"""

from __future__ import annotations

from copy import deepcopy
from typing import Any

WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def edit_period(
    schedule: dict[str, Any],
    period: str,
    days: list[str] | None = None,
    *,
    start: str | None = None,
    heat: int | None = None,
    cool: int | None = None,
    fan: str | None = None,
    rooms: list[int] | None = None,
    enabled: bool | None = None,
) -> dict[str, Any]:
    """A copy of ``schedule`` with ``period`` changed on ``days`` (all days when None).

    Only the fields given change. Raises ``ValueError`` when the schedule isn't timed, or a day
    named doesn't have that period.
    """
    edited = deepcopy(schedule)
    timed = edited.get("TimedSchedule") or {}
    day_blocks = {d.get("Day"): d for d in timed.get("Days") or []}
    if not day_blocks:
        raise ValueError("The thermostat has no timed schedule to edit")
    for day in days or list(day_blocks):
        block = day_blocks.get(day)
        match = [p for p in (block or {}).get("Periods") or [] if p.get("PeriodType") == period]
        if not match:
            raise ValueError(f"{day} has no {period} period")
        p = match[0]
        if start is not None:
            p["StartTime"] = start
        if heat is not None:
            p["HeatSetpoint"] = heat
        if cool is not None:
            p["CoolSetpoint"] = cool
        if fan is not None:
            p.setdefault("FanSwitch", {})["Position"] = fan
        if rooms is not None:
            p.setdefault("Priority", {})["SelectedRooms"] = sorted(rooms)
        if enabled is not None:
            p["IsCancelled"] = not enabled
    return edited
