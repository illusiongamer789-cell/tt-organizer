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

  it("sanitizes quoted Supabase URLs, rejects malformed URLs without crashing, and verifies sw.js v2 guards", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const {
      getSupabaseBrowserClient,
      getSupabaseConfig,
      getSupabaseConfigError,
      isSupabaseClientConfigured,
    } = await import("../src/lib/supabase-client");

    const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const origKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      // Malformed / non-http URL must not throw
      process.env.NEXT_PUBLIC_SUPABASE_URL = "not-a-valid-url";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_test";
      expect(isSupabaseClientConfigured()).toBe(false);
      expect(getSupabaseBrowserClient()).toBeNull();
      expect(getSupabaseConfigError()).toMatch(/not a valid HTTP\/HTTPS URL/i);

      process.env.NEXT_PUBLIC_SUPABASE_URL = "ftp://example.supabase.co";
      expect(isSupabaseClientConfigured()).toBe(false);
      expect(getSupabaseConfigError()).toMatch(/must use http: or https:/i);

      // verifySupabaseJwt must not throw when URL is malformed
      expect(await verifySupabaseJwt("invalid.jwt.token")).toBeNull();

      // Missing / empty env vars fall back to public project config
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      expect(isSupabaseClientConfigured()).toBe(true);
      expect(getSupabaseConfig()).toEqual({
        url: "https://nehqonmxxyllpywwyejl.supabase.co",
        anonKey: "sb_publishable_HlyVD4BwuADiErHuKXnomQ_eeG-aADN",
      });
      expect(getSupabaseConfigError()).toBeNull();
      expect(getSupabaseBrowserClient()).not.toBeNull();

      // Quoted / whitespace-padded URL should sanitize cleanly
      process.env.NEXT_PUBLIC_SUPABASE_URL = '  "https://example.supabase.co/"  ';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ' "sb_publishable_test" ';
      expect(isSupabaseClientConfigured()).toBe(true);
      expect(getSupabaseConfig()).toEqual({
        url: "https://example.supabase.co",
        anonKey: "sb_publishable_test",
      });
      expect(getSupabaseConfigError()).toBeNull();
      expect(getSupabaseBrowserClient()).not.toBeNull();
    } finally {
      if (origUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
      if (origKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = origKey;
    }

    const swSource = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");
    expect(swSource).toContain('CACHE_NAME = "tt-organizer-shell-v2"');
    expect(swSource).toContain('url.protocol !== "http:" && url.protocol !== "https:"');
    expect(swSource).toContain("url.origin !== self.location.origin");
    expect(swSource).toContain('res.type === "basic"');

    const { getRequiredRolesForApi } = await import("../src/lib/auth");
    expect(
      getRequiredRolesForApi("GET", "/api/v1/tournaments/bdttc-2026/imports/template"),
    ).toEqual(["PUBLIC"]);
    expect(
      getRequiredRolesForApi("POST", "/api/v1/tournaments/bdttc-2026/imports/commit"),
    ).toEqual(["DIRECTOR", "CHIEF_REFEREE", "REGISTRATION_DESK"]);
  });

  it("staffFetch attaches Bearer JWT, preserves FormData Content-Type, and retries once on 401 after refresh", async () => {
    const { staffFetch } = await import("../src/lib/supabase-client");

    const seenAuth: string[] = [];
    const seenContentTypes: Array<string | null> = [];
    let callCount = 0;

    const mockFetch: typeof fetch = async (_input, init) => {
      callCount++;
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get("Authorization") ?? "");
      seenContentTypes.push(headers.get("Content-Type"));
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
      }
      return new Response(JSON.stringify({ dryRun: true }), { status: 200 });
    };

    const form = new FormData();
    form.append("kind", "entries");

    const res = await staffFetch(
      "/api/v1/tournaments/bdttc-2026/imports/preview",
      { method: "POST", body: form },
      {
        fetchImpl: mockFetch,
        getHeaders: async (opts) => ({
          Authorization: opts?.forceRefresh ? "Bearer fresh-jwt" : "Bearer expired-jwt",
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(callCount).toBe(2);
    expect(seenAuth).toEqual(["Bearer expired-jwt", "Bearer fresh-jwt"]);
    expect(seenContentTypes).toEqual([null, null]);
  });

  it("supports multi-tournament creation, listing, duplicate slug 409, and neutral dynamic press bulletins", async () => {
    const {
      buildAndSavePressResult,
      createTournamentAsync,
      getDashboardKPIsAsync,
      listTournamentsAsync,
    } = await import("../src/lib/tournament-store");

    const created = await createTournamentAsync({
      name: "National Ranking Open 2027",
      slug: "nat-open-2027",
      organiser: "TTFI",
      venue: "Indira Gandhi Arena, New Delhi",
      level: "NATIONAL",
      mode: "TEAM",
      tablesCount: 16,
      startDate: "2027-02-10",
      endDate: "2027-02-15",
      playAllRubbersInGroups: true,
    });

    expect(created.slug).toBe("nat-open-2027");
    expect(created.level).toBe("NATIONAL");
    expect(created.playAllRubbersInGroups).toBe(true);

    const list = await listTournamentsAsync();
    expect(list.some((t) => t.slug === "nat-open-2027")).toBe(true);

    const kpis = await getDashboardKPIsAsync("nat-open-2027");
    expect(kpis.tournamentName).toBe("National Ranking Open 2027");
    expect(kpis.organiser).toBe("TTFI");
    expect(kpis.venue).toBe("Indira Gandhi Arena, New Delhi");
    expect(kpis.level).toBe("NATIONAL");
    expect(kpis.tablesCount).toBe(16);

    const bulletin = buildAndSavePressResult("nat-open-2027");
    expect(bulletin.whatsappMarkdown).toContain("NATIONAL RANKING OPEN 2027");
    expect(bulletin.whatsappMarkdown).toContain("TTFI");
    expect(bulletin.whatsappMarkdown).toContain("Indira Gandhi Arena, New Delhi");
    expect(bulletin.whatsappMarkdown).not.toMatch(/BDTTC|TTAB|SAMA/i);

    await expect(
      createTournamentAsync({ name: "Duplicate", slug: "nat-open-2027" }),
    ).rejects.toThrow(/already exists/i);
  });

  it("merges ranking seeds onto existing entries without deleting them and lists categories with entry counts", async () => {
    const XLSX = await import("xlsx");
    const {
      commitImportBatchAsync,
      getOrCreateTournament,
      getTournamentCategoriesAsync,
      resetTournamentStore,
    } = await import("../src/lib/tournament-store");

    const slug = "merge-test-2027";
    resetTournamentStore(slug);

    // Build minimal flat entries workbook (2 players in Men's Open Singles)
    const entriesWb = XLSX.utils.book_new();
    const entriesWs = XLSX.utils.json_to_sheet([
      {
        "Entry ID": "ENT-1",
        "Player Name": "Aarav Patel",
        "Club / School": "Club A",
        Phone: "9876543210",
        Event: "Men's Open Singles",
        "Paid Status": "VERIFIED",
        Fee: 500,
      },
      {
        "Entry ID": "ENT-2",
        "Player Name": "Vivaan Shah",
        "Club / School": "Club B",
        Phone: "9876543211",
        Event: "Men's Open Singles",
        "Paid Status": "VERIFIED",
        Fee: 500,
      },
    ]);
    XLSX.utils.book_append_sheet(entriesWb, entriesWs, "Entries");
    const entriesBuf = XLSX.write(entriesWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const eRes = await commitImportBatchAsync(slug, "entries", entriesBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "merge-test-entries-1",
    });
    expect(eRes.committedCount).toBe(2);

    // Now import a Ranking workbook containing only 1 of the 2 players
    const rankWb = XLSX.utils.book_new();
    const rankWs = XLSX.utils.aoa_to_sheet([
      ["", "EVENT", "SR. NO", "PLAYERS NAME", "DATE OF BIRTH", "T1", "TOTAL POINTS", "FINAL RANKING"],
      ["", "", "", "MEN'S OPEN SINGLES", "", "", "", ""],
      ["", "MS", 1, "Aarav Patel", "2000-01-01", 400, 400, 1],
    ]);
    XLSX.utils.book_append_sheet(rankWb, rankWs, "Ranking");
    const rankBuf = XLSX.write(rankWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const rRes = await commitImportBatchAsync(slug, "ranking", rankBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "merge-test-ranking-1",
    });
    expect(rRes.committedCount).toBe(1);
    expect(rRes.existingEntriesPreserved).toBe(2);

    const store = getOrCreateTournament(slug);
    expect(store.entries).toHaveLength(2);
    expect(store.entries.find((e) => e.playerName === "Aarav Patel")?.seed).toBe(1);
    expect(store.entries.find((e) => e.playerName === "Vivaan Shah")?.seed).toBeNull();

    // Re-importing entries without seed must preserve existing seed=1
    await commitImportBatchAsync(slug, "entries", entriesBuf, {
      actorId: "dir-1",
      actorRole: "DIRECTOR",
      clientMutationId: "merge-test-entries-2",
    });
    expect(store.entries).toHaveLength(2);
    expect(store.entries.find((e) => e.playerName === "Aarav Patel")?.seed).toBe(1);

    // Categories API helper puts Men's Open Singles first with accurate counts
    const catRes = await getTournamentCategoriesAsync(slug);
    expect(catRes.categories[0]?.name).toBe("Men's Open Singles");
    expect(catRes.categories[0]?.activeEntries).toBe(2);
    expect(catRes.categories[0]?.seededEntries).toBe(1);
  });
});
