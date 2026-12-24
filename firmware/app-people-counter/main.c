/*
 * People counter for a room: two beams tell the direction.
 *
 *   D2  outer IR sensor, D3 inner IR sensor (low = someone there)
 *   D15/D14  SSD1306 OLED
 *   D6  LED: the room light, on while someone is inside
 *
 * Outer first, then inner = came in; the other way round = went out.
 * Turning back in the doorway counts as nothing.
 */
#include "kit.h"

static int people, total;

static void show(void)
{
  oled_clear();
  oled_text(0, 0, 1, "People inside");
  oled_text(46, 18, 4, "%d", people);
  oled_text(0, 56, 1, "today: %d", total);
  oled_show();
  pin_write(D6, people > 0);
}

int main(void)
{
  int state = 0, path[8], n = 0;
  kit_init();
  pin_in(D2);
  pin_in(D3);
  pin_out(D6);
  oled_init();
  show();
  printf("People counter\r\n");
  while (1)
  {
    /* 0 nobody, 1 outer, 2 inner, 3 both. In: 1 3 2 0. Out: 2 3 1 0. */
    int now = (pin_read(D2) ? 0 : 1) + (pin_read(D3) ? 0 : 2);
    if (now != state)
    {
      state = now;
      if (now != 0 && n < 8)
      {
        path[n++] = now;
      }
      else if (now == 0)
      {
        if (n >= 2 && path[0] == 1 && path[n - 1] == 2)
        {
          people++;
          total++;
          printf("in: %d inside\r\n", people);
        }
        else if (n >= 2 && path[0] == 2 && path[n - 1] == 1)
        {
          people -= people > 0;
          printf("out: %d inside\r\n", people);
        }
        else
        {
          printf("turned back\r\n");
        }
        n = 0;
        show();
      }
    }
    wait_ms(10);
  }
}
