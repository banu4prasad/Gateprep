import json
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from fastapi_cache.backends.inmemory import InMemoryBackend
from fastapi_cache.coder import JsonCoder
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.models import Test, TestAttempt, TestStatus, User, UserRole

BASE_SUBMIT = datetime(2025, 2, 14, 10, 0, 0)


@pytest.fixture
def lb_env():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)()
    app.dependency_overrides[get_db] = lambda: session

    with TestClient(app, base_url="https://testserver") as client:
        admin = User(
            email="lb-admin@test.com",
            full_name="LB Admin",
            hashed_password=hash_password("pass123"),
            role=UserRole.admin,
            is_active=True,
        )
        session.add(admin)
        session.commit()
        session.refresh(admin)

        specs = [
            ("u1@test.com", "Alice Top", True, 5.0, 5.0, 1),
            ("u2@test.com", "Bob TieOne", True, 4.0, 5.0, 2),
            ("u3@test.com", "Carol TieTwo", True, 4.0, 5.0, 0),
            ("u4@test.com", "Dave Deactivated", False, None, 5.0, 4),
            ("u5@test.com", "Eve Zero", True, 0.0, 5.0, 5),
            ("u6@test.com", "Frank Negative", True, -1.0, 5.0, 3),
            ("u7@test.com", "Grace NoSubmit", True, None, 5.0, 7),
        ]
        users = []
        for email, name, is_active, *_ in specs:
            user = User(
                email=email,
                full_name=name,
                hashed_password=hash_password("pass123"),
                role=UserRole.aspirant,
                is_active=is_active,
            )
            users.append(user)
        session.add_all(users)
        session.commit()
        for user in users:
            session.refresh(user)

        test = Test(
            title="Golden CS Exam",
            duration_minutes=90,
            total_marks=5.0,
            is_published=True,
            created_by=admin.id,
        )
        session.add(test)
        session.commit()
        session.refresh(test)

        attempts = []
        for idx, (user, spec) in enumerate(zip(users, specs)):
            _, _, _, score, total_marks, tab_violations = spec
            submitted_at = BASE_SUBMIT + timedelta(minutes=idx + 1)
            if idx == 6:
                # In-progress attempt must not count toward leaderboard.
                att = TestAttempt(
                    user_id=user.id,
                    test_id=test.id,
                    status=TestStatus.in_progress,
                    score=None,
                    total_marks=total_marks,
                    tab_violations=tab_violations,
                    started_at=BASE_SUBMIT,
                    submitted_at=None,
                )
                session.add(att)
                session.commit()
                continue

            att = TestAttempt(
                user_id=user.id,
                test_id=test.id,
                status=TestStatus.submitted,
                score=score,
                total_marks=total_marks,
                tab_violations=tab_violations,
                started_at=BASE_SUBMIT,
                submitted_at=submitted_at,
            )
            session.add(att)
            session.commit()
            session.refresh(att)
            attempts.append(att)

            # Second attempt for u2 with higher score & different tab_violations must be ignored.
            if idx == 1:
                reattempt = TestAttempt(
                    user_id=user.id,
                    test_id=test.id,
                    status=TestStatus.submitted,
                    score=5.0,
                    total_marks=total_marks,
                    tab_violations=9,
                    started_at=BASE_SUBMIT + timedelta(hours=1),
                    submitted_at=BASE_SUBMIT + timedelta(hours=2),
                )
                session.add(reattempt)
                session.commit()

        yield client, engine, session, admin, users, test

    app.dependency_overrides.clear()
    session.close()
    engine.dispose()


def _cookies(user, session):
    sid = secrets.token_hex(16)
    user.current_session_id = sid
    user.session_started_at = datetime.now(timezone.utc)
    session.commit()
    token = create_access_token(
        {
            "sub": str(user.id),
            "role": user.role.value if hasattr(user.role, "value") else user.role,
            "sid": sid,
            "auth": "cookie",
        }
    )
    return {settings.AUTH_COOKIE_NAME: token}


def _expected_all_rows(users):
    return [
        {
            "rank": 1,
            "user_id": users[0].id,
            "full_name": "Alice Top",
            "score": 5.0,
            "total_marks": 5.0,
            "percentage": 100.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=1)).isoformat(),
            "tab_violations": 1,
        },
        {
            "rank": 2,
            "user_id": users[1].id,
            "full_name": "Bob TieOne",
            "score": 4.0,
            "total_marks": 5.0,
            "percentage": 80.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=2)).isoformat(),
            "tab_violations": 2,
        },
        {
            "rank": 3,
            "user_id": users[2].id,
            "full_name": "Carol TieTwo",
            "score": 4.0,
            "total_marks": 5.0,
            "percentage": 80.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=3)).isoformat(),
            "tab_violations": 0,
        },
        {
            "rank": 4,
            "user_id": users[3].id,
            "full_name": "Dave Deactivated",
            "score": None,
            "total_marks": 5.0,
            "percentage": 0.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=4)).isoformat(),
            "tab_violations": 4,
        },
        {
            "rank": 5,
            "user_id": users[4].id,
            "full_name": "Eve Zero",
            "score": 0.0,
            "total_marks": 5.0,
            "percentage": 0.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=5)).isoformat(),
            "tab_violations": 5,
        },
        {
            "rank": 6,
            "user_id": users[5].id,
            "full_name": "Frank Negative",
            "score": -1.0,
            "total_marks": 5.0,
            "percentage": -20.0,
            "submitted_at": (BASE_SUBMIT + timedelta(minutes=6)).isoformat(),
            "tab_violations": 3,
        },
    ]


def _expected_payload(
    test_id,
    users,
    *,
    viewer,
    current_user_rank,
    limit,
    offset,
    mask_peers=False,
    utc_suffix_on_hit=False,
):
    rows = _expected_all_rows(users)[offset : offset + limit]
    viewer_is_admin = viewer.role == UserRole.admin
    formatted_rows = []
    for row in rows:
        submitted_at = row["submitted_at"]
        if utc_suffix_on_hit and submitted_at is not None:
            submitted_at = f"{submitted_at}+00:00"
        tab_val = row["tab_violations"]
        if mask_peers and not viewer_is_admin and row["user_id"] != viewer.id:
            tab_val = None
        formatted_rows.append(
            {
                **{k: v for k, v in row.items() if k != "user_id"},
                "submitted_at": submitted_at,
                "tab_violations": tab_val,
                "is_current_user": row["user_id"] == viewer.id,
            }
        )
    return {
        "test_id": test_id,
        "test_title": "Golden CS Exam",
        "total_participants": 6,
        "current_user_rank": current_user_rank,
        "limit": limit,
        "offset": offset,
        "leaderboard": formatted_rows,
    }


def _assert_exact_json(resp, expected):
    assert resp.status_code == 200
    assert json.dumps(resp.json(), sort_keys=True) == json.dumps(expected, sort_keys=True)


def test_leaderboard_golden_full_responses_across_viewers_and_pages(lb_env):
    client, _engine, session, admin, users, test = lb_env
    test_id = test.id
    c_u2 = _cookies(users[1], session)
    c_u3 = _cookies(users[2], session)
    c_u5 = _cookies(users[4], session)
    c_u7 = _cookies(users[6], session)
    c_admin = _cookies(admin, session)

    # 1. First call for page 1 (MISS) by u2 (rank 2, tied with u3)
    miss_u2 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2)
    _assert_exact_json(
        miss_u2,
        _expected_payload(
            test_id,
            users,
            viewer=users[1],
            current_user_rank=2,
            limit=4,
            offset=0,
            mask_peers=True,
        ),
    )

    # 2. Second identical call for u2 (HIT; SQLite adds +00:00 via JsonCoder/pendulum)
    hit_u2 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2)
    _assert_exact_json(
        hit_u2,
        _expected_payload(
            test_id,
            users,
            viewer=users[1],
            current_user_rank=2,
            limit=4,
            offset=0,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 3. Different user on the same page (u3, rank 3) -> shared cache HIT
    same_page_u3 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u3)
    _assert_exact_json(
        same_page_u3,
        _expected_payload(
            test_id,
            users,
            viewer=users[2],
            current_user_rank=3,
            limit=4,
            offset=0,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 4. Off-page participant viewing page 1 (u5, rank 5) -> shared cache HIT
    off_page_u5 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u5)
    _assert_exact_json(
        off_page_u5,
        _expected_payload(
            test_id,
            users,
            viewer=users[4],
            current_user_rank=5,
            limit=4,
            offset=0,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 5. Non-participant viewing page 1 (u7, rank None) -> shared cache HIT
    non_part_u7 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u7)
    _assert_exact_json(
        non_part_u7,
        _expected_payload(
            test_id,
            users,
            viewer=users[6],
            current_user_rank=None,
            limit=4,
            offset=0,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 6. Admin viewer viewing page 1 (rank None, sees all tab_violations) -> shared cache HIT
    admin_p1 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_admin)
    _assert_exact_json(
        admin_p1,
        _expected_payload(
            test_id,
            users,
            viewer=admin,
            current_user_rank=None,
            limit=4,
            offset=0,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 7. Page 2 (limit=4, offset=4): MISS by u5 (on page 2), then HIT by u1 (off page 2)
    c_u1 = _cookies(users[0], session)
    p2_u5 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=4", cookies=c_u5)
    _assert_exact_json(
        p2_u5,
        _expected_payload(
            test_id,
            users,
            viewer=users[4],
            current_user_rank=5,
            limit=4,
            offset=4,
            mask_peers=True,
        ),
    )
    p2_u1 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=4", cookies=c_u1)
    _assert_exact_json(
        p2_u1,
        _expected_payload(
            test_id,
            users,
            viewer=users[0],
            current_user_rank=1,
            limit=4,
            offset=4,
            mask_peers=True,
            utc_suffix_on_hit=True,
        ),
    )

    # 8. Custom limit+offset window (limit=2, offset=1) covering tied rows 2 and 3 (MISS)
    window_u3 = client.get(f"/tests/{test_id}/leaderboard?limit=2&offset=1", cookies=c_u3)
    _assert_exact_json(
        window_u3,
        _expected_payload(
            test_id,
            users,
            viewer=users[2],
            current_user_rank=3,
            limit=2,
            offset=1,
            mask_peers=True,
        ),
    )


def test_leaderboard_current_user_rank_equals_row_rank_for_all_users_including_ties(lb_env):
    client, _engine, session, _admin, users, test = lb_env
    test_id = test.id

    for user, expected_rank in [
        (users[0], 1),
        (users[1], 2),
        (users[2], 3),
        (users[4], 5),
        (users[5], 6),
    ]:
        resp = client.get(
            f"/tests/{test_id}/leaderboard?limit=50&offset=0",
            cookies=_cookies(user, session),
        )
        assert resp.status_code == 200
        body = resp.json()
        matching = [row for row in body["leaderboard"] if row["is_current_user"]]
        assert len(matching) == 1
        assert all("user_id" not in row for row in body["leaderboard"])
        assert body["current_user_rank"] == matching[0]["rank"] == expected_rank


def test_leaderboard_cross_user_isolation_responses(lb_env):
    client, _engine, session, _admin, users, test = lb_env
    test_id = test.id
    c_u1 = _cookies(users[0], session)
    c_u2 = _cookies(users[1], session)

    body_a = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u1).json()
    body_b = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2).json()

    assert [e["is_current_user"] for e in body_a["leaderboard"]] == [True, False, False, False]
    assert [e["is_current_user"] for e in body_b["leaderboard"]] == [False, True, False, False]
    assert body_a["current_user_rank"] == 1
    assert body_b["current_user_rank"] == 2


def test_leaderboard_query_counts_per_path(lb_env):
    """Characterize SQL query counts across leaderboard cache paths."""
    client, engine, session, _admin, users, test = lb_env
    test_id = test.id
    c_u2 = _cookies(users[1], session)
    c_u3 = _cookies(users[2], session)
    c_u5 = _cookies(users[4], session)
    c_u7 = _cookies(users[6], session)

    queries: list[str] = []

    def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        # 1. Cold shared cache MISS (u2, on page): 1 auth + 3 shared helper queries (Test, total, page) = 4
        queries.clear()
        assert client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2).status_code == 200
        assert len(queries) == 4

        # 2. Repeat hit for same user on page (u2): 1 auth + 0 endpoint = 1
        queries.clear()
        assert client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2).status_code == 200
        assert len(queries) == 1

        # 3. Different user on the same page (u3): shared cache HIT + on-page rank (1 auth + 0 endpoint = 1)
        queries.clear()
        assert client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u3).status_code == 200
        assert len(queries) == 1

        # 4. Off-page participant (u5): shared cache HIT + 2 per-request queries (direct attempt lookup + rank count) = 3
        queries.clear()
        assert client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u5).status_code == 200
        assert len(queries) == 3
        assert "group by" not in queries[1].lower()

        # 5. Non-participant (u7): shared cache HIT + 1 per-request query (direct attempt lookup) = 2
        queries.clear()
        assert client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u7).status_code == 200
        assert len(queries) == 2
        assert "group by" not in queries[1].lower()
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)


def test_leaderboard_uses_single_shared_cache_entry_without_per_user_flags(lb_env):
    client, _engine, session, admin, users, test = lb_env
    test_id = test.id
    missing = client.get(
        f"/tests/{test_id + 999}/leaderboard?limit=4&offset=0",
        cookies=_cookies(users[0], session),
    )
    assert missing.status_code == 404
    assert len(InMemoryBackend._store) == 0

    for viewer in (users[1], users[2], users[4], admin):
        resp = client.get(
            f"/tests/{test_id}/leaderboard?limit=4&offset=0",
            cookies=_cookies(viewer, session),
        )
        assert resp.status_code == 200

    assert len(InMemoryBackend._store) == 1
    cache_key, entry = next(iter(InMemoryBackend._store.items()))
    assert f"test:{test_id}" in cache_key
    assert "user:" not in cache_key

    cached_obj = JsonCoder.decode(entry.data)
    assert "current_user_rank" not in cached_obj
    for row in cached_obj["leaderboard"]:
        assert "is_current_user" not in row


def test_leaderboard_masks_peer_tab_violations_for_aspirants_only(lb_env):
    client, _engine, session, admin, users, test = lb_env
    test_id = test.id
    c_u2 = _cookies(users[1], session)
    c_u5 = _cookies(users[4], session)
    c_admin = _cookies(admin, session)

    body_u2 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2).json()
    assert [row["tab_violations"] for row in body_u2["leaderboard"]] == [None, 2, None, None]

    body_u5 = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u5).json()
    assert [row["tab_violations"] for row in body_u5["leaderboard"]] == [None, None, None, None]

    body_admin = client.get(
        f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_admin
    ).json()
    assert [row["tab_violations"] for row in body_admin["leaderboard"]] == [1, 2, 0, 4]


def test_leaderboard_sets_private_cache_control_header(lb_env):
    client, _engine, session, _admin, users, test = lb_env
    test_id = test.id
    c_u2 = _cookies(users[1], session)
    c_u3 = _cookies(users[2], session)

    miss_resp = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u2)
    hit_resp = client.get(f"/tests/{test_id}/leaderboard?limit=4&offset=0", cookies=c_u3)

    for resp in (miss_resp, hit_resp):
        assert resp.status_code == 200
        assert resp.headers.get("cache-control") == "private, max-age=60"
        assert "x-fastapi-cache" not in resp.headers
        assert "etag" not in resp.headers
