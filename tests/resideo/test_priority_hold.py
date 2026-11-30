"""A room-priority change holds like a temperature change, as in the First Alert app.

Device side: tests/homes/t9-wifi-4-sensors.json (a T9 on a timed schedule, its NoHold push with
the next period at 17:00). The body is the app's (decompiled, 3.0.5); no device has confirmed one.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from pytest_homeassistant.common import MockConfigEntry

from custom_components.resideo.aioresideo import ResideoLiveFeed
from tests.homes import captured_pushes, load_home

from .conftest import advance_time, eid, home_api, setup_integration


async def test_room_change_while_following_holds_until_the_next_period(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    home = load_home("t9-wifi-4-sensors")
    device = home["data"]["devices"][0]
    api = home_api(home)
    await setup_integration(hass, mock_config_entry, api)
    mac = api.macs[0]
    no_hold = next(v for n, v in captured_pushes(device) if n == "Setpoint" and v["Status"] == "NoHold")
    api.streams[0].on_event(ResideoLiveFeed(mac, "Setpoint", no_hold))
    await advance_time(hass, 1)

    selected = device["priority"]["Priority"]["SelectedRooms"]
    await hass.services.async_call(
        "select", "select_option",
        {"entity_id": eid(hass, "select", f"{mac}_priority_mode_select"), "option": "FollowMe"},
        blocking=True,
    )
    api.async_set_priority.assert_awaited_once_with(
        mac, "FollowMe", sorted(selected), status="HoldUntil", hold_until="17:00:00"
    )


async def test_room_change_during_a_hold_until_keeps_its_end(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    """The home was read during a touchscreen hold until 05:00."""
    api = home_api(load_home("t9-wifi-4-sensors"))
    await setup_integration(hass, mock_config_entry, api)
    mac = api.macs[0]

    await hass.services.async_call(
        "select", "select_option",
        {"entity_id": eid(hass, "select", f"{mac}_priority_mode_select"), "option": "FollowMe"},
        blocking=True,
    )
    assert api.async_set_priority.await_args.kwargs == {"status": "HoldUntil", "hold_until": "05:00:00"}


async def test_set_priority_sets_type_and_rooms_in_one_held_write(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    api = home_api(load_home("t9-wifi-4-sensors"))
    await setup_integration(hass, mock_config_entry, api)
    mac = api.macs[0]

    await hass.services.async_call(
        "resideo", "set_priority",
        {"entity_id": eid(hass, "climate", f"{mac}_climate"), "priority_type": "PickARoom", "rooms": [3, 0]},
        blocking=True,
    )
    api.async_set_priority.assert_awaited_once_with(
        mac, "PickARoom", [0, 3], status="HoldUntil", hold_until="05:00:00"
    )


async def test_priority_rooms_sensor_lists_every_room(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    home = load_home("t9-wifi-4-sensors")
    device = home["data"]["devices"][0]
    api = home_api(home)
    await setup_integration(hass, mock_config_entry, api)

    attrs = hass.states.get(eid(hass, "sensor", f"{api.macs[0]}_priority_rooms")).attributes
    selected = set(device["priority"]["Priority"]["SelectedRooms"])
    assert attrs["priority_type"] == device["priority"]["Priority"]["PriorityType"]
    assert [r["id"] for r in attrs["rooms"]] == [r["Id"] for r in device["rooms"]["Rooms"]]
    assert {r["id"] for r in attrs["rooms"] if r["selected"]} == selected
