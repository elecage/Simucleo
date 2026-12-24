/* kit: NEC infrared remote, decoded from the times between falling edges. */
#include "kit.h"

static volatile int ir_command = -1;

static void ir_edge(void)
{
  static uint32_t last, bits;
  static int n = -1;
  uint32_t now = micros(), dt = now - last;
  last = now;
  if (dt > 12500 && dt < 14500) /* 9 ms + 4.5 ms: a frame starts */
  {
    n = 0;
    bits = 0;
    return;
  }
  if (n < 0 || dt < 900 || dt > 2600)
  {
    n = -1; /* a repeat code or noise */
    return;
  }
  bits = bits >> 1 | (dt > 1700 ? 0x80000000u : 0); /* 1.125 ms = 0, 2.25 ms = 1 */
  if (++n == 32)
  {
    n = -1;
    uint8_t cmd = (uint8_t)(bits >> 16), inv = (uint8_t)(bits >> 24);
    if ((cmd ^ inv) == 0xFF)
    {
      ir_command = cmd;
    }
  }
}

void ir_init(Pin p) { on_edge(p, FALLING, ir_edge); }

int ir_key(void)
{
  int c = ir_command;
  ir_command = -1;
  return c;
}
