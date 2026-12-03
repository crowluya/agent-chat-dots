package handler

import (
	"testing"
	"time"
)

func TestHourlyUsageWindow(t *testing.T) {
	now := time.Date(2026, 10, 23, 4, 0, 0, 0, time.UTC)
	start, end, err := hourlyUsageWindow("2026-10-23", "Asia/Shanghai", now)
	if err != nil || start.UTC().Format(time.RFC3339) != "2026-10-22T16:00:00Z" || end.UTC().Format(time.RFC3339) != "2026-10-23T16:00:00Z" {
		t.Fatalf("unexpected window: %s %s %v", start, end, err)
	}
	for _, c := range []struct {
		date, zone string
		at         time.Time
		hours      time.Duration
	}{
		{"2026-03-08", "America/Los_Angeles", time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC), 23},
		{"2026-11-01", "America/Los_Angeles", time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC), 25},
		{"2026-10-23", "Asia/Kolkata", now, 24},
	} {
		a, b, err := hourlyUsageWindow(c.date, c.zone, c.at)
		if err != nil || b.Sub(a) != c.hours*time.Hour {
			t.Fatalf("%+v: %s %s %v", c, a, b, err)
		}
	}
	for _, c := range [][2]string{{"2026-10-24", "UTC"}, {"2026-02-30", "UTC"}, {"2025-10-23", "UTC"}, {"2026-10-23", "invalid"}, {"2026-10-23", "Local"}, {"2026-10-23", ""}} {
		if _, _, err := hourlyUsageWindow(c[0], c[1], now); err == nil {
			t.Fatalf("accepted invalid window %v", c)
		}
	}
	if _, _, err := hourlyUsageWindow("2025-10-24", "UTC", now); err != nil {
		t.Fatal(err)
	}
	a, _, err := hourlyUsageWindow("", "America/Los_Angeles", now)
	if err != nil || a.Format("2006-01-02") != "2026-10-22" {
		t.Fatalf("wrong local today: %s %v", a, err)
	}
}
