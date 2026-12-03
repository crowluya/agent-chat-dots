package handler

import (
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	obsmetrics "github.com/multica-ai/multica/server/internal/metrics"
)

type hourlyUsageRow struct {
	Hour             int   `json:"hour"`
	InputTokens      int64 `json:"input_tokens"`
	OutputTokens     int64 `json:"output_tokens"`
	CacheReadTokens  int64 `json:"cache_read_tokens"`
	CacheWriteTokens int64 `json:"cache_write_tokens"`
}

// GetDashboardUsageHourly uses the same workspace rollup as usage/daily.
// An optional inclusive end date groups the selected range by local hour of day.
func (h *Handler) GetDashboardUsageHourly(w http.ResponseWriter, r *http.Request) {
	workspace := h.resolveWorkspaceID(r)
	if _, ok := h.workspaceMember(w, r, workspace); !ok {
		return
	}
	timezone := r.URL.Query().Get("tz")
	if timezone == "" {
		timezone = h.resolveViewingTZ(r)
	}
	query := r.URL.Query()
	now := time.Now()
	start, end, err := hourlyUsageWindow(query.Get("date"), timezone, now)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	lastDate := query.Get("end")
	if lastDate != "" {
		lastDay, nextDay, err := hourlyUsageWindow(lastDate, timezone, now)
		if query.Get("date") == "" || err != nil || lastDay.Before(start) {
			writeError(w, http.StatusBadRequest, "invalid hourly date range")
			return
		}
		end = nextDay
	}
	var runtime pgtype.UUID
	if id := query.Get("runtime_id"); id != "" {
		var ok bool
		runtime, ok = parseUUIDOrBadRequest(w, id, "runtime_id")
		if !ok {
			return
		}
		rt, _, ok := h.requireRuntimeReadAccess(w, r, obsmetrics.RuntimeLookupSourceRuntimeAPI, id)
		if !ok {
			return
		}
		if uuidToString(rt.WorkspaceID) != workspace {
			writeError(w, http.StatusNotFound, "runtime not found")
			return
		}
	}
	rows, err := h.DB.Query(r.Context(), `
 SELECT EXTRACT(HOUR FROM bucket_hour AT TIME ZONE $5::text)::int,
 SUM(input_tokens)::bigint, SUM(output_tokens)::bigint,
 SUM(cache_read_tokens)::bigint, SUM(cache_write_tokens)::bigint
 FROM task_usage_hourly
 WHERE workspace_id = $1 AND bucket_hour >= $2 AND bucket_hour < $3
 AND ($4::uuid IS NULL OR runtime_id = $4)
 GROUP BY EXTRACT(HOUR FROM bucket_hour AT TIME ZONE $5::text)
 ORDER BY 1`, parseUUID(workspace), start, end, runtime, timezone)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list hourly usage")
		return
	}
	defer rows.Close()
	data := make([]hourlyUsageRow, 0, 24)
	for rows.Next() {
		var row hourlyUsageRow
		if err := rows.Scan(&row.Hour, &row.InputTokens, &row.OutputTokens, &row.CacheReadTokens, &row.CacheWriteTokens); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to read hourly usage")
			return
		}
		data = append(data, row)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to read hourly usage")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Date     string           `json:"date"`
		End      string           `json:"end,omitempty"`
		Timezone string           `json:"timezone"`
		Hours    []hourlyUsageRow `json:"hours"`
	}{start.Format("2006-01-02"), lastDate, timezone, data})
}
