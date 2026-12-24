/*
 * Sunrise alarm clock: the lamp brightens like a sunrise before the bell.
 *
 *   D15/D14  DS3231 clock 0x68, SSD1306 OLED 0x3C
 *   D5   NeoPixel ring, 12 LEDs     D8  passive buzzer
 *   D4   button to GND: stop the alarm
 *   B1   sets the alarm 20 s ahead, to try it
 *
 * Console: "alarm 07:30" sets the time.
 */
#include "kit.h"

#define SUNRISE_S 15 /* half an hour in a real one */

int main(void)
{
  static Button stop = {D4}, demo = {BUTTON};
  int alarm = 7 * 3600; /* seconds of the day */
  bool done = false;
  uint32_t t = 0;
  char line[32];
  kit_init();
  oled_init();
  pixels_init(12);
  printf("Sunrise alarm: alarm HH:MM, or press B1\r\n");
  while (1)
  {
    static Clock c;
    if (every(&t, 200))
    {
      rtc_read(&c);
    }
    int now = c.hour * 3600 + c.minute * 60 + c.second, h, m;
    if (button_pressed(&demo))
    {
      alarm = (now + 20) % 86400;
      done = false;
      printf("alarm in 20 s\r\n");
    }
    if (console_line(line, sizeof line) && sscanf(line, "alarm %d:%d", &h, &m) == 2)
    {
      alarm = (h % 24 * 60 + m % 60) * 60;
      done = false;
      printf("alarm %02d:%02d\r\n", h % 24, m % 60);
    }
    int left = (alarm - now + 86400) % 86400;
    bool ringing = !done && left > 86400 - 60; /* for a minute */
    if (left > SUNRISE_S && left < 86400 - 60)
    {
      done = false; /* armed again for the next day */
    }
    if (ringing && button_pressed(&stop))
    {
      done = true;
      printf("good morning\r\n");
    }
    /* From deep red over orange to warm white. */
    float sun = ringing ? 1 : left <= SUNRISE_S ? 1 - (float)left / SUNRISE_S : 0;
    pixels_fill(done ? 0 : hsv(10 + 30 * sun, 1 - 0.6f * sun * sun, sun * sun));
    pixels_show();
    static bool was;
    if (ringing && !was)
    {
      printf("wake up!\r\n");
    }
    was = ringing;
    uint32_t beat = millis() % 1000;
    tone(D8, ringing && (beat < 100 || (beat > 200 && beat < 300)) ? 1760 : 0);
    oled_clear();
    oled_text(16, 8, 2, "%02d:%02d:%02d", c.hour, c.minute, c.second);
    oled_text(16, 36, 1, ringing ? "WAKE UP!" : "alarm %02d:%02d:%02d", alarm / 3600, alarm / 60 % 60, alarm % 60);
    oled_bar(16, 50, 96, 8, sun);
    oled_show();
    wait_ms(40);
  }
}
