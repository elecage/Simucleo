/*
 * Egg incubator: PID keeps 37.5 °C, the eggs are turned now and then.
 *
 *   A0  temperature of the box (0.5 V + 10 mV/°C)
 *   D6  HEAT, D3 FAN of the box (PWM)
 *   D9  servo: turns the egg tray
 *   D15/D14  SSD1306 OLED: temperature curve
 *
 * Console: "kp 0.08", "ki 0.004", "kd 0.1" and "set 37.5" tune it live.
 */
#include "kit.h"

int main(void)
{
  Pid pid = {.kp = 0.1f, .ki = 0.006f, .kd = 0.2f, .min = 0, .max = 1};
  static float curve[128];
  float target = 37.5f, c, value, duty = 0;
  int n = 0, side = 0;
  uint32_t t = 0, t_turn = 0, t_show = 0;
  char line[24], what[8];
  kit_init();
  pwm_init(D6, 1000);
  pwm_init(D3, 1000);
  servo_init(D9);
  servo_write(D9, 60);
  oled_init();
  c = (adc_volts(A0) - 0.5f) * 100;
  printf("Incubator: %.1f C\r\n", target);
  while (1)
  {
    if (every(&t, 100))
    {
      float sum = 0;
      for (int i = 0; i < 8; i++)
      {
        sum += adc_volts(A0);
      }
      c = (sum / 8 - 0.5f) * 100;
      duty = pid_step(&pid, target, c, 0.1f);
      pwm_write(D6, duty);
      pwm_write(D3, c > target + 1 ? 1 : 0); /* the fan only helps out */
    }
    if (every(&t_turn, 20000))
    {
      side = !side;
      servo_write(D9, side ? 120 : 60);
      printf("eggs turned\r\n");
    }
    if (console_line(line, sizeof line) && sscanf(line, "%7s %f", what, &value) == 2)
    {
      if (!strcmp(what, "kp")) pid.kp = value;
      if (!strcmp(what, "ki")) pid.ki = value;
      if (!strcmp(what, "kd")) pid.kd = value;
      if (!strcmp(what, "set")) target = value;
      printf("kp %.3f ki %.4f kd %.3f set %.1f\r\n", pid.kp, pid.ki, pid.kd, target);
    }
    if (every(&t_show, 500))
    {
      curve[n++ % 128] = c;
      printf("%.2f C, heater %.0f %%\r\n", c, duty * 100);
      oled_clear();
      oled_text(0, 0, 1, "%.1f C  heat %.0f%%", c, duty * 100);
      for (int x = 0; x < 128; x += 4)
      {
        oled_pixel(x, 36, true); /* the target line */
      }
      for (int i = 0; i < 128 && i < n; i++)
      {
        float v = curve[(n - 1 - i) % 128];
        oled_pixel(127 - i, (int)clampf(36 - (v - target) * 2, 10, 63), true);
      }
      oled_show();
    }
    wait_ms(5);
  }
}
