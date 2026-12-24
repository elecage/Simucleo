/*
 * Home controlled from a phone over Bluetooth.
 *
 *   HC-05: TXD → D2, RXD ← D8 (USART1, 9600 baud)
 *   D6  LED: living room lamp (PWM)
 *   D7  relay IN (low = on) → 5 V fan
 *   D9  servo: window blind
 *   D15/D14  AHT20 temperature and humidity
 *
 * From the phone: lamp 0–100, fan on|off, blind 0–100, status, help
 */
#include "kit.h"

static int lamp, blind;
static bool fan;

static void apply(void)
{
  pwm_write(D6, (float)lamp / 100);
  pin_write(D7, !fan);
  servo_write(D9, (float)blind * 1.8f);
}

static void status(void)
{
  float c = 0, h = 0;
  aht20_read(&c, &h);
  bt_printf("lamp %d%%, fan %s, blind %d%%, %.1f C, %.0f%%\r\n", lamp, fan ? "on" : "off", blind, c, h);
}

int main(void)
{
  char line[48];
  int n;
  kit_init();
  bt_init();
  pwm_init(D6, 1000);
  pin_out(D7);
  servo_init(D9);
  apply();
  printf("Waiting for the phone (Bluetooth tab)\r\n");
  while (1)
  {
    if (bt_line(line, sizeof line))
    {
      printf("phone: %s\r\n", line);
      if (sscanf(line, "lamp %d", &n) == 1)
      {
        lamp = n < 0 ? 0 : n > 100 ? 100 : n;
      }
      else if (sscanf(line, "blind %d", &n) == 1)
      {
        blind = n < 0 ? 0 : n > 100 ? 100 : n;
      }
      else if (!strcmp(line, "fan on") || !strcmp(line, "fan off"))
      {
        fan = line[5] == 'n';
      }
      else if (strcmp(line, "status") != 0)
      {
        bt_printf("lamp 0-100 | fan on/off | blind 0-100 | status\r\n");
        continue;
      }
      apply();
      status();
    }
    wait_ms(10);
  }
}
