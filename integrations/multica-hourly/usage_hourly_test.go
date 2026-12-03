package handler

import (
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// Requires an isolated migrated test database, using the locked version's fixtures.
func TestDashboardUsageHourlySelectedDay(t *testing.T) {
	if testHandler == nil {
		t.Fatal("isolated database required")
	}
	ctx := context.Background()
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	date := time.Now().In(loc).Format("2006-01-02")
	start, _, err := hourlyUsageWindow(date, "Asia/Shanghai", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var agent string
	if err := testPool.QueryRow(ctx, "SELECT id FROM agent WHERE workspace_id=$1 LIMIT 1", testWorkspaceID).Scan(&agent); err != nil {
		t.Fatal(err)
	}
	read := func() map[int]hourlyUsageRow {
		w := httptest.NewRecorder()
		testHandler.GetDashboardUsageHourly(w, newRequest("GET", "/api/dashboard/usage/hourly?date="+date+"&tz=Asia%2FShanghai&runtime_id="+testRuntimeID, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("response %d: %s", w.Code, w.Body.String())
		}
		var report struct {
			Date     string           `json:"date"`
			Timezone string           `json:"timezone"`
			Hours    []hourlyUsageRow `json:"hours"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
			t.Fatal(err)
		}
		if report.Date != date || report.Timezone != "Asia/Shanghai" {
			t.Fatalf("wrong scope: %+v", report)
		}
		out := map[int]hourlyUsageRow{}
		for _, row := range report.Hours {
			out[row.Hour] = row
		}
		return out
	}
	before := read()
	t.Cleanup(func() {
		if _, err := testPool.Exec(ctx, "DELETE FROM task_usage_hourly WHERE workspace_id=$1 AND provider='hourly-selected-day-test'", testWorkspaceID); err != nil {
			t.Error(err)
		}
	})
	for _, sample := range []struct {
		at     time.Time
		model  string
		tokens int
	}{{start.Add(-time.Hour), "before", 9000}, {start, "a", 100}, {start, "b", 200}, {start.Add(time.Hour), "a", 400}, {start.AddDate(0, 0, 1), "after", 9000}} {
		_, err := testPool.Exec(ctx, `INSERT INTO task_usage_hourly(bucket_hour,workspace_id,runtime_id,agent_id,project_id,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,event_count) VALUES($1,$2,$3,$4,NULL,'hourly-selected-day-test',$5,$6,0,0,0,1)`, sample.at, testWorkspaceID, testRuntimeID, agent, sample.model, sample.tokens)
		if err != nil {
			t.Fatal(err)
		}
	}
	after := read()
	if after[0].InputTokens-before[0].InputTokens != 300 || after[1].InputTokens-before[1].InputTokens != 400 {
		t.Fatalf("wrong day/hour grouping: before=%+v after=%+v", before, after)
	}
	for _, query := range []string{"date=invalid&tz=UTC", "date=" + date + "&tz=invalid", "date=" + date + "&tz=UTC&runtime_id=invalid"} {
		w := httptest.NewRecorder()
		testHandler.GetDashboardUsageHourly(w, newRequest("GET", "/api/dashboard/usage/hourly?"+query, nil))
		if w.Code != http.StatusBadRequest {
			t.Fatalf("accepted %s: %d", query, w.Code)
		}
	}
	w := httptest.NewRecorder()
	request := httptest.NewRequest("GET", "/api/dashboard/usage/hourly?date="+date+"&tz=UTC", nil)
	request.Header.Set("X-Workspace-ID", testWorkspaceID)
	testHandler.GetDashboardUsageHourly(w, request)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated response: %d", w.Code)
	}
}

// v0.8.2 private-runtime access is owner-only, even for workspace admins.
func TestDashboardUsageHourlyRuntimeVisibility(t *testing.T) {
	if testHandler == nil {
		t.Fatal("isolated database required")
	}
	runtime, owner, member := runtimeVisibilityFixture(t)
	for _, tc := range []struct {
		user   string
		status int
	}{
		{owner, http.StatusOK},
		{member, http.StatusNotFound},
		{testUserID, http.StatusNotFound},
	} {
		w := httptest.NewRecorder()
		testHandler.GetDashboardUsageHourly(w, newRequestAs(tc.user, "GET", "/api/dashboard/usage/hourly?tz=UTC&runtime_id="+runtime, nil))
		if w.Code != tc.status {
			t.Fatalf("actor %s: got %d want %d: %s", tc.user, w.Code, tc.status, w.Body.String())
		}
	}
}

// Both selected dates must remain distinct; a later backend upgrade must not
// replace these exact day windows with a multi-day hour-of-day distribution.
func TestDashboardUsageHourlyCalendarDays(t *testing.T) {
	if testHandler == nil {
		t.Fatal("isolated database required")
	}
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now := time.Now().In(loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	runtime := dbfx.Runtime(t, "Hourly calendar runtime")
	agent := dbfx.Agent(t, "Hourly calendar agent", runtime)
	other := dbfx.Workspace(t, "Other hourly workspace", "other-hourly-calendar")
	dbfx.Member(t, other, testUserID, "owner")
	otherRuntime := dbfx.Runtime(t, "Other hourly runtime", testutil.Cols{"workspace_id": other})
	otherAgent := dbfx.Agent(t, "Other hourly agent", otherRuntime, testutil.Cols{"workspace_id": other})
	for _, sample := range []struct {
		at                               time.Time
		workspace, runtime, agent, model string
		input                            int
	}{
		{today.Add(-time.Hour), testWorkspaceID, runtime, agent, "yesterday", 10},
		{today, testWorkspaceID, runtime, agent, "today-a", 20},
		{today, testWorkspaceID, runtime, agent, "today-b", 30},
		{today.AddDate(0, 0, 1), testWorkspaceID, runtime, agent, "tomorrow", 1000},
		{today, other, otherRuntime, otherAgent, "other-workspace", 9000},
	} {
		dbfx.InsertNoID(t, "task_usage_hourly", testutil.Cols{
			"bucket_hour": sample.at, "workspace_id": sample.workspace, "runtime_id": sample.runtime, "agent_id": sample.agent,
			"provider": "hourly-calendar-test", "model": sample.model,
			"input_tokens": sample.input, "output_tokens": sample.input * 2, "cache_read_tokens": sample.input * 3, "cache_write_tokens": sample.input * 4,
		}, "workspace_id=$1 AND runtime_id=$2 AND provider=$3 AND model=$4", sample.workspace, sample.runtime, "hourly-calendar-test", sample.model)
	}
	for _, tc := range []struct {
		name                string
		offset, hour, total int
	}{{"today", 0, 0, 50}, {"yesterday", -1, 23, 10}, {"empty", -2, 0, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			date := today.AddDate(0, 0, tc.offset).Format("2006-01-02")
			var report struct {
				Date     string           `json:"date"`
				Timezone string           `json:"timezone"`
				Hours    []hourlyUsageRow `json:"hours"`
			}
			testutil.Call(t, testHandler.GetDashboardUsageHourly, newRequest("GET", "/api/dashboard/usage/hourly?date="+date+"&tz=Asia%2FShanghai&runtime_id="+runtime, nil)).Want(http.StatusOK).JSON(&report)
			if report.Date != date || report.Timezone != "Asia/Shanghai" {
				t.Fatalf("wrong calendar scope: %+v", report)
			}
			if tc.total == 0 {
				if len(report.Hours) != 0 {
					t.Fatalf("empty day: %+v", report)
				}
				return
			}
			if len(report.Hours) != 1 {
				t.Fatalf("wrong hours: %+v", report)
			}
			r := report.Hours[0]
			if r.Hour != tc.hour || r.InputTokens != int64(tc.total) || r.OutputTokens != int64(tc.total*2) || r.CacheReadTokens != int64(tc.total*3) || r.CacheWriteTokens != int64(tc.total*4) {
				t.Fatalf("wrong day totals: %+v", report)
			}
		})
	}
	w := httptest.NewRecorder()
	testHandler.GetDashboardUsageHourly(w, newRequest("GET", "/api/dashboard/usage/hourly?tz=UTC&runtime_id="+otherRuntime, nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("cross-workspace runtime accepted: %d", w.Code)
	}
}

func TestDashboardUsageHourlyCapability(t *testing.T) {
	var config struct {
		Supported bool `json:"selected_day_hourly_usage_supported"`
	}
	testutil.Call(t, testHandler.GetConfig, httptest.NewRequest("GET", "/api/config", nil)).Want(http.StatusOK).JSON(&config)
	if !config.Supported {
		t.Fatal("public capability must declare the compiled selected-day route")
	}
}

func TestDashboardUsageHourlyRangeMatchesDaily(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	today := sinceFromDays(time.Now(), 0, loc)
	firstDay, lastDay := today.AddDate(0, 0, -3), today.AddDate(0, 0, -1)
	date, end := firstDay.Format(time.DateOnly), lastDay.Format(time.DateOnly)

	workspace := dbfx.Workspace(t, "Hourly range parity", "hourly-range-parity")
	dbfx.Member(t, workspace, testUserID, "owner")
	currentRuntime := dbfx.Runtime(t, "Current runtime", testutil.Cols{"workspace_id": workspace})
	agent := dbfx.Agent(t, "Range agent", currentRuntime, testutil.Cols{"workspace_id": workspace})
	// Rollup records are retained independently of the current runtime roster.
	historicalRuntime := "00000000-0000-4000-8000-000000000909"
	for _, sample := range []struct {
		at      time.Time
		runtime string
		tokens  int
	}{
		{firstDay.Add(-time.Hour), currentRuntime, 1_000},
		{firstDay, currentRuntime, 10},
		{firstDay.AddDate(0, 0, 1), historicalRuntime, 20},
		{lastDay.Add(23 * time.Hour), historicalRuntime, 30},
		{today, currentRuntime, 2_000},
	} {
		dbfx.InsertNoID(t, "task_usage_hourly", testutil.Cols{
			"bucket_hour": sample.at, "workspace_id": workspace, "runtime_id": sample.runtime,
			"agent_id": agent, "provider": "hourly-range-test", "model": "range",
			"input_tokens": sample.tokens, "output_tokens": sample.tokens * 2,
			"cache_read_tokens": sample.tokens * 3, "cache_write_tokens": sample.tokens * 4,
		}, "workspace_id=$1 AND bucket_hour=$2", workspace, sample.at)
	}
	request := func(path string) *http.Request {
		return testutil.WithHeaders(newRequest("GET", path, nil), "X-Workspace-ID", workspace)
	}
	var daily []DashboardUsageDailyResponse
	testutil.Call(t, testHandler.GetDashboardUsageDaily,
		request("/api/dashboard/usage/daily?days=4&tz=Asia%2FShanghai")).Want(http.StatusOK).JSON(&daily)
	var dailyTotal [4]int64
	for _, row := range daily {
		if row.Date >= date && row.Date <= end {
			dailyTotal[0] += row.InputTokens
			dailyTotal[1] += row.OutputTokens
			dailyTotal[2] += row.CacheReadTokens
			dailyTotal[3] += row.CacheWriteTokens
		}
	}

	var report struct {
		Date  string           `json:"date"`
		End   string           `json:"end"`
		Hours []hourlyUsageRow `json:"hours"`
	}
	path := "/api/dashboard/usage/hourly?tz=Asia%2FShanghai&date=" + date
	testutil.Call(t, testHandler.GetDashboardUsageHourly,
		request(path+"&end="+end)).Want(http.StatusOK).JSON(&report)
	if report.Date != date || report.End != end || len(report.Hours) != 2 ||
		report.Hours[0].Hour != 0 || report.Hours[0].InputTokens != 30 ||
		report.Hours[1].Hour != 23 || report.Hours[1].InputTokens != 30 {
		t.Fatalf("wrong range or lost historical usage: %+v", report)
	}
	var hourlyTotal [4]int64
	for _, row := range report.Hours {
		hourlyTotal[0] += row.InputTokens
		hourlyTotal[1] += row.OutputTokens
		hourlyTotal[2] += row.CacheReadTokens
		hourlyTotal[3] += row.CacheWriteTokens
	}
	if hourlyTotal != dailyTotal || dailyTotal != [4]int64{60, 120, 180, 240} {
		t.Fatalf("hourly totals %v, daily totals %v", hourlyTotal, dailyTotal)
	}
	testutil.Call(t, testHandler.GetDashboardUsageHourly,
		request(path+"&end="+end+"&runtime_id="+currentRuntime)).Want(http.StatusOK).JSON(&report)
	if len(report.Hours) != 1 || report.Hours[0].InputTokens != 10 {
		t.Fatalf("runtime request lost its scope: %+v", report)
	}
	for _, badEnd := range []string{"invalid", firstDay.AddDate(0, 0, -1).Format(time.DateOnly), today.AddDate(0, 0, 1).Format(time.DateOnly)} {
		testutil.Call(t, testHandler.GetDashboardUsageHourly, request(path+"&end="+badEnd)).Want(http.StatusBadRequest)
	}
}
