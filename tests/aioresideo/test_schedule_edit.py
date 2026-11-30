"""Editing one period of a timed schedule (shape of a T9's schedule read, 2026-11-20)."""

from __future__ import annotations

import copy

import pytest

from custom_components.resideo.aioresideo.schedule import edit_period


def _period(kind: str, start: str, heat: int, cool: int, rooms: list[int], cancelled: bool = False) -> dict:
    return {"IsCancelled": cancelled, "PeriodType": kind, "PeriodName": kind, "StartTime": start,
            "HeatSetpoint": heat, "CoolSetpoint": cool, "FanSwitch": {"Position": "Auto", "Speed": None},
            "Priority": {"PriorityType": "PickARoom", "SelectedRooms": rooms}}


SCHEDULE = {
    "ScheduleType": "Timed", "Subtype": "NA",
    "TimedSchedule": {"Days": [
        {"Day": day, "Periods": [_period("Wake", "06:45:00", 65, 77, [1]),
                                 _period("Away", "00:00:00", 62, 85, [0], cancelled=True),
                                 _period("Sleep", "20:00:00", 63, 75, [1, 4])]}
        for day in ("Monday", "Tuesday", "Saturday")
    ]},
}


def test_changes_only_the_fields_given_on_the_days_given() -> None:
    original = copy.deepcopy(SCHEDULE)
    edited = edit_period(SCHEDULE, "Wake", ["Monday"], start="06:30:00", heat=66, rooms=[4, 1])

    assert SCHEDULE == original  # input untouched
    monday, tuesday = edited["TimedSchedule"]["Days"][:2]
    wake = monday["Periods"][0]
    assert (wake["StartTime"], wake["HeatSetpoint"], wake["CoolSetpoint"]) == ("06:30:00", 66, 77)
    assert wake["Priority"]["SelectedRooms"] == [1, 4]
    assert tuesday == original["TimedSchedule"]["Days"][1]
    assert monday["Periods"][1:] == original["TimedSchedule"]["Days"][0]["Periods"][1:]


def test_all_days_by_default_and_enabling_a_cancelled_period() -> None:
    edited = edit_period(SCHEDULE, "Away", enabled=True, fan="Circulate")
    for day in edited["TimedSchedule"]["Days"]:
        away = day["Periods"][1]
        assert away["IsCancelled"] is False
        assert away["FanSwitch"] == {"Position": "Circulate", "Speed": None}


def test_unknown_period_or_untimed_schedule_is_refused() -> None:
    with pytest.raises(ValueError):
        edit_period(SCHEDULE, "Custom1")
    with pytest.raises(ValueError):
        edit_period({"ScheduleType": "Geofenced"}, "Wake")
