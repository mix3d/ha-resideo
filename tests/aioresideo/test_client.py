"""Client transport tests — headers, 401-retry, timeout mapping, single-flight refresh.

HTTP is mocked at the aiohttp layer with ``aioresponses``; no live API is touched.
"""

from __future__ import annotations

import asyncio
import time

import aiohttp
import pytest
from aioresponses import CallbackResult, aioresponses

from custom_components.resideo.aioresideo.client import ResideoClient, ResideoCommand
from custom_components.resideo.aioresideo.const import (
    API_BASE_URL,
    OAUTH_TOKEN_URL,
    OCP_APIM_SUBSCRIPTION_KEY,
    THERMOSTAT_V1,
    THERMOSTAT_V2,
)
from custom_components.resideo.aioresideo.exceptions import (
    ResideoApiError,
    ResideoAuthError,
    ResideoConnectionError,
    ResideoUnavailableError,
)

MAC = "AABBCCDDEEFF"
# Reads of the shadow/configuration use v2 (the {DeviceId, Reported, Desired} wrapper); /priority,
# /group/0/rooms and every command use v1. See const.py.
DEVICE_URL = f"{API_BASE_URL}{THERMOSTAT_V2.format(mac=MAC)}"
DEVICE_URL_V1 = f"{API_BASE_URL}{THERMOSTAT_V1.format(mac=MAC)}"


@pytest.fixture
async def session():
    async with aiohttp.ClientSession() as s:
        yield s


def _fresh_client(session: aiohttp.ClientSession, **kwargs) -> ResideoClient:
    """A client whose access token is valid for the whole test (no refresh needed)."""
    return ResideoClient(
        session,
        refresh_token="rt",
        access_token="at",
        expires_at=time.time() + 3600,
        **kwargs,
    )


async def test_request_sends_required_headers(session) -> None:
    """Every call must carry the bearer token AND the Azure APIM subscription key."""
    client = _fresh_client(session)
    seen_headers: dict = {}

    def capture(url, **kwargs):
        seen_headers.update(kwargs["headers"])
        return CallbackResult(status=200, payload={"DeviceId": MAC})

    with aioresponses() as m:
        m.get(DEVICE_URL, callback=capture)
        data = await client.get_device(MAC)

    assert data == {"DeviceId": MAC}
    assert seen_headers["Authorization"] == "Bearer at"
    assert seen_headers["Ocp-Apim-Subscription-Key"] == OCP_APIM_SUBSCRIPTION_KEY
    assert "User-Agent" in seen_headers


async def test_write_carries_channel_id_and_returns_transaction(session) -> None:
    """Writes inject ChannelId and hand back the 202 TransactionId body."""
    client = _fresh_client(session)
    seen_body: dict = {}

    def capture(url, **kwargs):
        seen_body.update(kwargs["json"])
        return CallbackResult(status=202, payload={"TransactionId": "tx-1"})

    with aioresponses() as m:
        m.put(f"{DEVICE_URL_V1}/coolSetpoint", callback=capture)
        result = await client.set_cool_setpoint(MAC, 74)

    assert result == {"TransactionId": "tx-1"}
    assert seen_body["ChannelId"] == "ds-notification-service"
    assert seen_body["SetpointValue"] == 74.0
    assert seen_body["SetpointStatus"] == "PermanentHold"


async def test_command_callback_gets_the_body_as_sent_and_the_result(session) -> None:
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.put(f"{DEVICE_URL_V1}/coolSetpoint", status=202, payload={"TransactionId": "tx-1"})
        await client.set_cool_setpoint(MAC, 74)

    (command,) = seen
    assert command.mac == MAC
    assert command.command == "coolSetpoint"
    assert command.body == {
        "SetpointStatus": "PermanentHold",
        "SetpointValue": 74.0,
        "ChannelId": "ds-notification-service",
    }
    assert command.result == {"TransactionId": "tx-1"}
    assert command.error is None


@pytest.mark.parametrize(
    ("route", "call", "body"),
    [
        pytest.param(
            "heatSetpoint",
            lambda c: c.set_heat_setpoint(MAC, 64, status="HoldUntil", hold_until="17:00:00"),
            {"SetpointStatus": "HoldUntil", "SetpointValue": 64.0, "HoldUntil": "17:00:00"},
            id="setpoint",
        ),
        pytest.param(
            "hold",
            lambda c: c.set_hold(MAC, "HoldUntil", hold_until="05:00:00"),
            {"Status": "HoldUntil", "HoldUntil": "05:00:00"},
            id="hold",
        ),
    ],
)
async def test_hold_until_bodies_match_the_first_alert_app(session, route, call, body) -> None:
    """The app's bodies (Android 3.0.5, decompiled); not yet confirmed by a device."""
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.put(f"{DEVICE_URL_V1}/{route}", status=202, payload={"TransactionId": "tx-1"})
        await call(client)

    (command,) = seen
    assert command.body == {**body, "ChannelId": "ds-notification-service"}


async def test_command_callback_gets_a_refused_write_and_the_error_still_raises(session) -> None:
    """A rejected body is the evidence that matters most, so it is reported, not swallowed."""
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.put(f"{DEVICE_URL_V1}/freezeProtection", status=400, payload={"error": "bad value"})
        with pytest.raises(ResideoApiError):
            await client.set_freeze_protection(MAC, 41)

    (command,) = seen
    assert command.command == "freezeProtection"
    assert command.body["LowLimitDegrees"] == 41
    assert command.result is None
    assert isinstance(command.error, ResideoApiError)
    assert command.error.status == 400
    assert command.error.body == {"error": "bad value"}


async def test_401_refreshes_and_retries_once(session) -> None:
    """A stale-token 401 forces a refresh and retries exactly once with the new token."""
    client = _fresh_client(session)
    auth_headers: list[str] = []

    def capture_401(url, **kwargs):
        auth_headers.append(kwargs["headers"]["Authorization"])
        return CallbackResult(status=401)

    def capture_ok(url, **kwargs):
        auth_headers.append(kwargs["headers"]["Authorization"])
        return CallbackResult(status=200, payload={"DeviceId": MAC})

    with aioresponses() as m:
        m.get(DEVICE_URL, callback=capture_401)
        m.post(OAUTH_TOKEN_URL, payload={"access_token": "new", "expires_in": 3600})
        m.get(DEVICE_URL, callback=capture_ok)
        data = await client.get_device(MAC)

    assert data == {"DeviceId": MAC}
    assert auth_headers == ["Bearer at", "Bearer new"]


async def test_persistent_401_raises_auth_error(session) -> None:
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, status=401)
        m.post(OAUTH_TOKEN_URL, payload={"access_token": "new", "expires_in": 3600})
        m.get(DEVICE_URL, status=401)
        with pytest.raises(ResideoAuthError):
            await client.get_device(MAC)


async def test_timeout_maps_to_connection_error(session) -> None:
    """aiohttp raises bare TimeoutError on total-timeout — it must not escape unmapped."""
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, exception=TimeoutError())
        with pytest.raises(ResideoConnectionError):
            await client.get_device(MAC)


async def test_client_error_maps_to_connection_error(session) -> None:
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, exception=aiohttp.ClientConnectionError("boom"))
        with pytest.raises(ResideoConnectionError):
            await client.get_device(MAC)


async def test_api_error_carries_status_and_body(session) -> None:
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, status=404, payload={"error": "no such device"})
        with pytest.raises(ResideoApiError) as excinfo:
            await client.get_device(MAC)
    assert excinfo.value.status == 404
    assert excinfo.value.body == {"error": "no such device"}


# Resideo's edge answers a refused request with this, verbatim — captured live from
# api.resideo.com, which has served it for every /ris-public-api/* call since Sept 2026.
MAINTENANCE_BODY = {
    "statusCode": 503,
    "message": "The API is temporarily down for planned maintenance. Please try again later.",
}


async def test_503_is_an_unavailable_error_carrying_resideos_own_words(session) -> None:
    """A refused request must be distinguishable from any other failure, and must keep the
    text verbatim — it is the only thing Resideo tells the user."""
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, status=503, payload=MAINTENANCE_BODY)
        with pytest.raises(ResideoUnavailableError) as excinfo:
            await client.get_device(MAC)
    err = excinfo.value
    # Still an API error, so every existing `except ResideoApiError` arm keeps working.
    assert isinstance(err, ResideoApiError)
    assert err.status == 503
    assert err.service_message == MAINTENANCE_BODY["message"]


async def test_503_without_a_json_body_still_classifies(session) -> None:
    """Front Door blanket blocks often return HTML or nothing — the classification can't
    depend on a parseable body."""
    client = _fresh_client(session)
    with aioresponses() as m:
        m.get(DEVICE_URL, status=503, body="<html>Service Unavailable</html>")
        with pytest.raises(ResideoUnavailableError) as excinfo:
            await client.get_device(MAC)
    assert excinfo.value.service_message is None


async def test_other_5xx_stays_a_plain_api_error(session) -> None:
    """502/504 are 'the backend broke', a genuinely transient story that must not be
    reported to the user as Resideo refusing us."""
    client = _fresh_client(session)
    for status in (500, 502, 504):
        with aioresponses() as m:
            m.get(DEVICE_URL, status=status)
            with pytest.raises(ResideoApiError) as excinfo:
                await client.get_device(MAC)
        assert not isinstance(excinfo.value, ResideoUnavailableError)
        assert excinfo.value.status == status


async def test_concurrent_refresh_is_single_flight(session) -> None:
    """Parallel callers must share ONE refresh (Auth0 reuse detection can revoke the grant)."""
    client = ResideoClient(session, refresh_token="rt")
    calls = 0

    async def fake_refresh(refresh_token: str) -> dict:
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)  # hold the lock so the others must wait
        return {"access_token": "new", "refresh_token": "rt2", "expires_in": 3600}

    client._auth.refresh = fake_refresh  # type: ignore[method-assign]
    tokens = await asyncio.gather(*(client.async_ensure_token() for _ in range(5)))

    assert calls == 1
    assert set(tokens) == {"new"}
    assert client.refresh_token == "rt2"  # the rotated token was adopted


async def test_refresh_keeps_old_token_when_not_rotated_and_fires_callback(session) -> None:
    updates: list[dict] = []
    client = ResideoClient(session, refresh_token="rt", token_updated_cb=updates.append)
    with aioresponses() as m:
        # Auth0 does not always rotate: no refresh_token in the response.
        m.post(OAUTH_TOKEN_URL, payload={"access_token": "new", "expires_in": 3600})
        token = await client.async_ensure_token()
    assert token == "new"
    assert client.refresh_token == "rt"
    assert updates and updates[0]["refresh_token"] == "rt"


async def test_invalid_refresh_token_raises_auth_error(session) -> None:
    client = ResideoClient(session, refresh_token="rt")
    with aioresponses() as m:
        m.post(OAUTH_TOKEN_URL, status=401)
        with pytest.raises(ResideoAuthError):
            await client.async_ensure_token()


async def test_end_vacation_sends_the_apps_vacation_body(session) -> None:
    """The First Alert app's vacationHold body (decompiled), from a captured VacationHold block."""
    from tests.homes import load_home

    vacation = load_home("t9-wifi-vacation")["data"]["devices"][0]["shadow"]["Reported"]["VacationHold"]
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.put(
            "https://api.ha.resideo.com/ris-public-api/api/v1/devices/thermostats/vacationHold",
            status=202, payload={"TransactionId": "tx-1"},
        )
        await client.set_vacation_enabled(MAC, vacation, False)

    (command,) = seen
    assert command.command == "vacationHold"
    assert command.body == {
        "VacationStart": "2026-11-21T01:45:00.000+00:00",
        "VacationEnd": "2026-11-28T02:30:00.000+00:00",
        "Settings": [
            {
                "Enabled": False,
                "DeviceId": MAC,
                "VacationStart": "2026-11-21T01:45:00.000+00:00",
                "VacationEnd": "2026-11-28T02:30:00.000+00:00",
                "HeatSetpoint": 55.0,
                "CoolSetpoint": 85.0,
                "FanSwitch": {"Position": "Auto"},
                "VacationSensorPriority": {"PriorityType": "PickARoom", "SelectedRooms": [0]},
            }
        ],
        "ChannelId": "ds-notification-service",
    }


async def test_schedule_is_read_and_replaced_whole(session) -> None:
    """The app's GET and "Update Schedule" PUT share one v1 route (decompiled, 3.0.5)."""
    url = "https://api.ha.resideo.com/ris-public-api/api/v1/devices/thermostats/" + MAC + "/schedule"
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.get(url, payload={"DeviceId": MAC, "ScheduleType": "Timed", "ScheduleConfigurations": []})
        m.put(url, status=202, payload={"TransactionId": "tx-1"})
        schedule = await client.get_schedule(MAC)
        # Only the app model's keys go back; a ChannelId left in by a caller is replaced.
        await client.set_schedule(MAC, {**schedule, "ChannelId": "x"})

    (command,) = seen
    assert command.command == "schedule"
    assert command.body == {"ScheduleType": "Timed", "ChannelId": "ds-notification-service"}


async def test_priority_sends_the_apps_body(session) -> None:
    """The First Alert app's /priority body (decompiled, 3.0.5): no Rooms, HoldUntil when held."""
    url = "https://api.ha.resideo.com/ris-public-api/api/v1/devices/thermostats/" + MAC + "/priority"
    seen: list[ResideoCommand] = []
    client = _fresh_client(session, command_cb=seen.append)

    with aioresponses() as m:
        m.put(url, status=202, payload={"TransactionId": "tx-1"}, repeat=True)
        await client.set_priority(MAC, "PickARoom", [0, 1], status="HoldUntil", hold_until="17:00:00")
        await client.set_priority(MAC, "FollowMe", [0], status="PermanentHold")

    assert [c.body for c in seen] == [
        {"PriorityStatus": "HoldUntil", "CurrentPriority": {"PriorityType": "PickARoom", "SelectedRooms": [0, 1]},
         "HoldUntil": "17:00:00", "ChannelId": "ds-notification-service"},
        {"PriorityStatus": "PermanentHold", "CurrentPriority": {"PriorityType": "FollowMe", "SelectedRooms": [0]},
         "ChannelId": "ds-notification-service"},
    ]
