/*
 * D-day clock: how many days until (or since) a date.
 *
 *   D15/D14  DS3231 clock 0x68, 16×2 LCD 0x27
 *   D4  button to GND: next event
 *
 * Console: "set 2027-01-01 09:00:00" sets the clock,
 *          "event 2027-03-02 School" changes the event shown.
 */
#include "kit.h"

typedef struct { int year, month, day; char name[12]; } Event;

static Event events[] = {{2027, 1, 1, "New Year"}, {2027, 3, 2, "School"}, {2027, 11, 18, "Exam"}};
#define EVENTS 3

/* Days since 1 March of year 0: counting from March puts the leap day last. */
static int day_number(int y, int m, int d)
{
  if (m <= 2)
  {
    y--;
    m += 12;
  }
  return 365 * y + y / 4 - y / 100 + y / 400 + (153 * (m - 3) + 2) / 5 + d - 1;
}

int main(void)
{
  static Button next = {D4};
  int i = 0;
  uint32_t t = 0;
  char line[48];
  Clock c = {0};
  kit_init();
  lcd_init();
  printf("D-day clock\r\n");
  while (1)
  {
    bool changed = button_pressed(&next);
    if (changed)
    {
      i = (i + 1) % EVENTS;
    }
    if (console_line(line, sizeof line))
    {
      Clock n = {0};
      Event e;
      if (sscanf(line, "set %d-%d-%d %d:%d:%d", &n.year, &n.month, &n.day, &n.hour, &n.minute, &n.second) >= 3)
      {
        n.weekday = (day_number(n.year, n.month, n.day) + 3) % 7 + 1;
        rtc_write(&n);
      }
      else if (sscanf(line, "event %d-%d-%d %11s", &e.year, &e.month, &e.day, e.name) == 4)
      {
        events[i] = e;
      }
      changed = true;
    }
    if (every(&t, 500) || changed)
    {
      rtc_read(&c);
      const Event *e = &events[i];
      int left = day_number(e->year, e->month, e->day) - day_number(c.year, c.month, c.day);
      char d[12];
      snprintf(d, sizeof d, left > 0 ? "D-%d" : left < 0 ? "D+%d" : "D-DAY", abs(left));
      lcd_print(0, "%02d/%02d  %02d:%02d:%02d", c.month, c.day, c.hour, c.minute, c.second);
      lcd_print(1, "%s %s", e->name, d);
      if (changed || c.second % 10 == 0)
      {
        printf("%04d-%02d-%02d: %s %s\r\n", c.year, c.month, c.day, e->name, d);
      }
    }
    wait_ms(10);
  }
}
