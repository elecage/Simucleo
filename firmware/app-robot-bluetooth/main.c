/*
 * Robot car driven from a phone.
 *
 *   Robot car: motors D3 D6 / D5 A3, TRIG D12, ECHO D4
 *   HC-05: TXD → D2, RXD ← D8 (9600 baud)
 *
 * From the phone: f forward, b back, l left, r right, s stop, or
 * "go 60 30" for the two wheels in percent. The car stops by itself in
 * front of an obstacle, and one second after the last command, in case the
 * connection breaks.
 */
#include "kit.h"

int main(void)
{
  float left = 0, right = 0;
  uint32_t last = 0;
  char line[32];
  int a, b;
  kit_init();
  bt_init();
  robot_init();
  printf("Robot car: f b l r s (Bluetooth)\r\n");
  while (1)
  {
    if (bt_line(line, sizeof line))
    {
      last = millis();
      switch (line[0])
      {
        case 'f': left = right = 0.6f; break;
        case 'b': left = right = -0.5f; break;
        case 'l': left = -0.35f; right = 0.35f; break;
        case 'r': left = 0.35f; right = -0.35f; break;
        case 'g':
          if (sscanf(line, "go %d %d", &a, &b) == 2)
          {
            left = (float)a / 100;
            right = (float)b / 100;
          }
          break;
        default: left = right = 0; break;
      }
      bt_printf("ok %s\r\n", line);
      printf("%s: %.0f %.0f\r\n", line, left * 100, right * 100);
    }
    float d = robot_distance();
    if (d < 15 && left + right > 0)
    {
      left = right = 0;
      bt_printf("obstacle at %.0f cm\r\n", d);
      printf("obstacle at %.0f cm\r\n", d);
    }
    if (millis() - last > 1000)
    {
      left = right = 0;
    }
    robot_drive(left, right);
    wait_ms(20);
  }
}
