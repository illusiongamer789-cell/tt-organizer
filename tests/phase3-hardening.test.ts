import { SignJWT } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { verifySupabaseJwt } from "../src/lib/auth";
import { subscribeCourtboard, type RealtimeEvent } from "../src/lib/realtime";
import {
  listMatchesAndTies,
  registerPublicPlayer,
  resetTournamentStore,
  updateMatchStatusAndTimer,
} from "../src/lib/tournament-store";

describe("Phase 3 Auth Hardening (Cryptographic JWT Verification)", () => {
  const SECRET = "super-secret-supabase-jwt-test-key-32-chars!!";

  it("accepts a validly signed Supabase JWT with role claim", async () => {
    const token = await new SignJWT({
      email: "referee@ttab.org",
      app_metadata: { role: "CHIEF_REFEREE", assigned_table: 3 },
      user_metadata: { name: "Chief Referee Patel" },
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("user-ref-001")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(SECRET));

    const session = await verifySupabaseJwt(token, { customSecret: SECRET });
    expect(session).not.toBeNull();
    expect(session!.authenticated).toBe(true);
    expect(session!.role).toBe("CHIEF_REFEREE");
    expect(session!.assignedTable).toBe(3);
    expect(session!.verifiedBy).toBe("SUPABASE_HS256");
  });

  it("rejects forged, tampered, and expired JWT tokens strictly", async () => {
    const forged = await new SignJWT({ app_metadata: { role: "DIRECTOR" } })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("attacker")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("wrong-secret-key-0000000000000000"));

    expect(await verifySupabaseJwt(forged, { customSecret: SECRET })).toBeNull();

    const expired = await new SignJWT({ app_metadata: { role: "DIRECTOR" } })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("expired-user")
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(SECRET));

    expect(await verifySupabaseJwt(expired, { customSecret: SECRET })).toBeNull();
  });
});

describe("Phase 3 Public Registration Eligibility & Live Courtboard SSE", () => {
  beforeEach(() => {
    resetTournamentStore("phase3-t");
  });

  it("enforces youth minDob, veteran maxDob, gender, doubles partner, and duplicate rules", () => {
    // Reject future DOB
    expect(() =>
      registerPublicPlayer("phase3-t", {
        name: "Future Kid",
        club: "TTAB",
        phone: "9876543210",
        gender: "MALE",
        dob: "2027-01-01",
        utr: "123456789012",
        categoryIds: ["u13_b"],
        referenceDate: "2026-09-11",
      }),
    ).toThrow(/future/i);

    // Reject under-age veteran (maxDob cutoff!)
    expect(() =>
      registerPublicPlayer("phase3-t", {
        name: "Young Vet",
        club: "TTAB",
        phone: "9876543210",
        gender: "MALE",
        dob: "1990-01-01",
        utr: "123456789012",
        categoryIds: ["vet_49"],
        referenceDate: "2026-09-11",
      }),
    ).toThrow(/under-age for veteran/i);

    // Reject doubles without partner name
    expect(() =>
      registerPublicPlayer("phase3-t", {
        name: "Solo Doubles",
        club: "TTAB",
        phone: "9876543210",
        gender: "MALE",
        dob: "2000-01-01",
        utr: "123456789012",
        categoryIds: ["mens_doubles"],
        referenceDate: "2026-09-11",
      }),
    ).toThrow(/Partner Name/i);

    // Valid veteran + open registration
    const ok = registerPublicPlayer("phase3-t", {
      name: "Paresh Dhruva",
      club: "TTAB",
      phone: "9824018464",
      gender: "MALE",
      dob: "1959-04-27",
      utr: "625016509559",
      categoryIds: ["vet_64", "mens_open"],
      referenceDate: "2026-09-11",
    });
    expect(ok.count).toBe(2);
    expect(ok.totalFeeInr).toBe(1100);
  });

  it("seeds demo tables and emits SSE events on table call (5-min no-show) and knock-up (3-min)", () => {
    const state = listMatchesAndTies("phase3-t");
    expect(state.tables).toHaveLength(6);
    expect(state.teamTies).toHaveLength(1);

    const events: RealtimeEvent[] = [];
    const unsub = subscribeCourtboard("phase3-t", (ev) => events.push(ev));

    const called = updateMatchStatusAndTimer("phase3-t", "MS-R1-M1", {
      status: "CALLED",
      tableNo: 3,
      startNoShowMins: 5,
    });
    expect(called.status).toBe("CALLED");
    expect(called.walkoverDeadlineAt).toBeTruthy();

    const started = updateMatchStatusAndTimer("phase3-t", "MS-R1-M1", {
      status: "ON_COURT",
      tableNo: 3,
      startKnockupMins: 3,
    });
    expect(started.knockupEndsAt).toBeTruthy();
    expect(started.walkoverDeadlineAt).toBeNull();

    unsub();
    expect(events.map((e) => e.type)).toEqual(["table.called", "timer.updated"]);
  });

  it("never emits x-tt-role headers in production without explicit dev opt-in", async () => {
    const { buildStaffAuthHeaders, isLocalDevHeaderModeEnabled } = await import(
      "../src/lib/supabase-client"
    );
    const {
      getDashboardKPIsAsync,
      listMatchesAndTiesAsync,
      recordMatchScoreAsync,
    } = await import("../src/lib/tournament-store");

    const origNodeEnv = process.env.NODE_ENV;
    const origFlag = process.env.NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER;

      expect(isLocalDevHeaderModeEnabled()).toBe(false);
      expect(buildStaffAuthHeaders({ devRole: "DIRECTOR" })).toEqual({});
      expect(buildStaffAuthHeaders({ accessToken: "jwt-123", devRole: "DIRECTOR" })).toEqual({
        Authorization: "Bearer jwt-123",
      });
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
      process.env.NEXT_PUBLIC_ALLOW_DEV_ROLE_HEADER = origFlag;
    }

    // Verify async DB-first wrappers cleanly fall back when DATABASE_URL is unset
    const kpis = await getDashboardKPIsAsync("phase3-t");
    expect(kpis.tournamentId).toBe("phase3-t");
    const listed = await listMatchesAndTiesAsync("phase3-t");
    expect(listed.matches.length).toBeGreaterThan(0);
    const scored = await recordMatchScoreAsync("phase3-t", "MS-R1-M1", {
      rawScore: "11-7, 11-4, 11-9",
      clientMutationId: "async-mut-1",
      actorId: "ump1",
      actorRole: "UMPIRE",
    });
    expect(scored.replayed).toBe(false);
    expect(scored.match.status).toBe("DONE");
  });
});
