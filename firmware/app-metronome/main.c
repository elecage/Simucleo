/*
 * Metronome with tap tempo.
 *
 *   A0  potentiometer: 40–208 beats a minute
 *   D4  button to GND: tap the tempo (4 taps)
 *   D5  button to GND: 2/4, 3/4, 4/4, 6/8
 *   D8  passive buzzer, D6 LED
 *   D15/D14  SSD1306 OLED: a swinging pendulum
 *
 * The beat comes from a timer interrupt, so drawing cannot delay it.
 */
#include "kit.h"

static volatile int bar = 4, beat;
static volatile uint32_t beat_at, beat_us = 500000;

static void tick(void)
{
  static uint32_t left;
  if (left > 1000)
  {
    left -= 1000;
    uint32_t age = micros() - beat_at;
    if (age > 30000)
    {
      pwm_write(D8, 0);
      pin_write(D6, 0);
    }
    return;
  }
  left += beat_us - 1000;
  beat = (beat + 1) % bar;
  beat_at = micros();
  tone(D8, beat == 0 ? 1760 : 1175); /* the first beat is higher */
  pin_write(D6, 1);
}

int main(void)
{
  static Button tap = {D4}, meter = {D5};
  static const int METERS[] = {2, 3, 4, 6};
  int m = 2, knob = adc_read(A0), bpm = 120, taps = 0;
  uint32_t t = 0, first = 0, last_tap = 0;
  kit_init();
  pin_out(D6);
  oled_init();
  knob = -1000;
  tone(D8, 1000);
  tone(D8, 0);
  timer_every(1000, tick);
  while (1)
  {
    int k = adc_read(A0);
    int before = bpm;
    if (abs(k - knob) > 60) /* the knob counts only when it is turned */
    {
      knob = k;
      bpm = map_range(k, 0, 4095, 40, 208);
    }
    if (button_pressed(&tap))
    {
      uint32_t now = millis();
      if (taps == 0 || now - last_tap > 2000)
      {
        taps = 0;
        first = now;
      }
      last_tap = now;
      if (++taps >= 4)
      {
        bpm = (int)clampf(60000.0f * (float)(taps - 1) / (float)(now - first), 40, 208);
      }
    }
    if (button_pressed(&meter))
    {
      m = (m + 1) % 4;
      bar = METERS[m];
      printf("%d beats a bar\r\n", bar);
    }
    if (bpm != before)
    {
      beat_us = 60000000u / (uint32_t)bpm;
      printf("%d bpm\r\n", bpm);
    }
    if (every(&t, 50))
    {
      float p = (float)(micros() - beat_at) / (float)beat_us;
      float a = 0.6f * cosf(3.1416f * clampf(p, 0, 1)) * (beat & 1 ? -1.0f : 1.0f);
      oled_clear();
      oled_line(96, 62, 96 + (int)(55 * sinf(a)), 62 - (int)(55 * cosf(a)));
      oled_text(0, 0, 2, "%d", bpm);
      oled_text(0, 18, 1, "bpm");
      oled_text(0, 44, 2, "%d/%d", beat + 1, bar);
      oled_show();
    }
    wait_ms(2);
  }
}
