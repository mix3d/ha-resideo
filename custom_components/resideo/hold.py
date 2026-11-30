"""Which hold a change from Home Assistant starts or keeps: the First Alert app's rule.

The app uses one rule for a temperature change and a room-priority change alike (Android 3.0.5,
decompiled, 0x9f0f54; the fork's docs/first-alert-app-hold-api.md), as the T9's own hold options
say: "Use current temperature, fan, and comfort priority settings until…".
"""

from __future__ import annotations

from .aioresideo import ResideoThermostat
from .aioresideo.const import (
    SCHEDULE_TYPE_TIMED,
    SETPOINT_HOLD_UNTIL,
    SETPOINT_NO_HOLD,
    SETPOINT_PERMANENT_HOLD,
    SETPOINT_STANDBY,
    SETPOINT_TEMPORARY_HOLD,
)


def follows_timed_schedule(device: ResideoThermostat) -> bool:
    return device.schedule_type == SCHEDULE_TYPE_TIMED


def write_hold(device: ResideoThermostat | None) -> tuple[str, str | None]:
    """The status (and HoldUntil end) a change should carry.

    A change keeps whatever hold is in place (a HoldUntil keeps its end, a vacation goes on).
    Only following the schedule starts one: until the next period on a timed schedule, as on
    the touchscreen; a TemporaryHold on other schedules; a PermanentHold with the schedule off.
    """
    status = device.setpoint_status if device else None
    if status not in (None, SETPOINT_NO_HOLD, SETPOINT_STANDBY):
        if status != SETPOINT_HOLD_UNTIL:
            return status, None
        if device.hold_until:
            return SETPOINT_HOLD_UNTIL, device.hold_until
        return SETPOINT_PERMANENT_HOLD, None  # a HoldUntil whose end we never saw
    if not (device and device.schedule_enabled):
        return SETPOINT_PERMANENT_HOLD, None
    if follows_timed_schedule(device) and device.next_period_time:
        return SETPOINT_HOLD_UNTIL, device.next_period_time
    return SETPOINT_TEMPORARY_HOLD, None
