package handler

import (
	"fmt"
	"time"
)

// A calendar-day window, not a fixed 24-hour duration: DST days may be 23/25h.
func hourlyUsageWindow(date, timezone string, now time.Time) (time.Time, time.Time, error) {
	loc, err := time.LoadLocation(timezone)
	if err != nil || timezone == "" || timezone == "Local" {
		return time.Time{}, time.Time{}, fmt.Errorf("invalid timezone")
	}
	if date == "" {
		date = now.In(loc).Format("2006-01-02")
	}
	start, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil || start.Format("2006-01-02") != date {
		return time.Time{}, time.Time{}, fmt.Errorf("invalid date")
	}
	localNow := now.In(loc)
	today := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, loc)
	if start.Before(today.AddDate(0, 0, -364)) || start.After(today) {
		return time.Time{}, time.Time{}, fmt.Errorf("date must be within the last 365 calendar days")
	}
	return start, start.AddDate(0, 0, 1), nil
}
