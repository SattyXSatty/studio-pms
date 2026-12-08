/**
 * Pure dated artist booking aggregator (PRD §4 Team load, docs/test-vectors.json weekly_booking_minutes).
 * Working week is Mon–Sat (6 working days * 480 min = 2880 min/week capacity per artist).
 */

export const WEEKLY_CAPACITY_MINUTES = 6 * 480; // 2880 minutes (Mon–Sat, 8h/day)

export interface DatedBookingRow {
  artistKey: string;
  artistName: string;
  artistId: string;
  projectId: string;
  bookingDate: string; // YYYY-MM-DD
  minutes: number;
}

export interface ArtistWeeklyLoad {
  artistId: string;
  artistKey: string;
  artistName: string;
  totalMinutes: number;
  bookedDays: number;
  capacityMinutes: number;
  overbooked: boolean;
}

export function aggregateWeeklyBookings(
  rows: DatedBookingRow[],
  weekStart: string,
  weekEnd: string
): ArtistWeeklyLoad[] {
  const byArtist = new Map<string, ArtistWeeklyLoad>();

  for (const row of rows) {
    if (row.bookingDate < weekStart || row.bookingDate > weekEnd) continue;
    const existing = byArtist.get(row.artistId);
    if (existing) {
      existing.totalMinutes += row.minutes;
      existing.bookedDays = Number((existing.totalMinutes / 480).toFixed(2));
      existing.overbooked = existing.totalMinutes > WEEKLY_CAPACITY_MINUTES;
    } else {
      byArtist.set(row.artistId, {
        artistId: row.artistId,
        artistKey: row.artistKey,
        artistName: row.artistName,
        totalMinutes: row.minutes,
        bookedDays: Number((row.minutes / 480).toFixed(2)),
        capacityMinutes: WEEKLY_CAPACITY_MINUTES,
        overbooked: row.minutes > WEEKLY_CAPACITY_MINUTES,
      });
    }
  }

  return Array.from(byArtist.values()).sort((a, b) => b.totalMinutes - a.totalMinutes);
}
