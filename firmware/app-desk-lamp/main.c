/*
 * Desk lamp that tops up daylight: the darker the room, the brighter the
 * lamp, so the desk always gets about 500 lx.
 *
 *   D15/D14  BH1750 light sensor 0x23 (room light), SSD1306 OLED
 *   D6   LED: the lamp (up to 500 lx on the desk)
 *   D7   PIR sensor: off when nobody has moved for 20 s
 */
#include "kit.h"

#define WANTED 500.0f
#define LAMP_MAX 500.0f

int main(void)
{
  float room = 0, duty = 0;
  uint32_t seen = 0, t = 0;
  kit_init();
  oled_init();
  pin_in(D7);
  pwm_init(D6, 1000);
  printf("Desk lamp: %.0f lx wanted\r\n", WANTED);
  while (1)
  {
    if (pin_read(D7))
    {
      seen = millis();
    }
    bool present = millis() - seen < 20000;
    float want = present ? clampf((WANTED - room) / LAMP_MAX, 0, 1) : 0;
    duty += clampf(want - duty, -0.02f, 0.02f); /* no sudden changes */
    pwm_write(D6, duty);
    if (every(&t, 250))
    {
      bh1750_read(&room);
      oled_clear();
      oled_text(0, 0, 1, "Room %.0f lx", room);
      oled_text(0, 14, 1, "Lamp %.0f %%", duty * 100);
      oled_bar(0, 28, 128, 12, duty);
      oled_text(0, 50, 1, present ? "Someone is here" : "Nobody here");
      oled_show();
      static int n;
      if (++n % 4 == 0)
      {
        printf("room %.0f lx, lamp %.0f %%, desk %.0f lx\r\n", room, duty * 100, room + duty * LAMP_MAX);
      }
    }
    wait_ms(20);
  }
}
