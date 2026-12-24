/*
 * Clap switch: two claps switch the lamp, one is ignored.
 *
 *   D2  sound sensor DO (low while loud)
 *   D7  LED
 *
 * The second clap has to come 150–800 ms after the first: closer is the
 * echo of the same clap, later is another noise.
 */
#include "kit.h"

static volatile uint32_t clap_at;
static volatile bool clapped;

static void loud(void)
{
  if (millis() - clap_at > 150) /* once per clap */
  {
    clap_at = millis();
    clapped = true;
  }
}

int main(void)
{
  uint32_t first = 0;
  bool lamp = false;
  kit_init();
  pin_out(D7);
  on_edge(D2, FALLING, loud);
  printf("Clap twice\r\n");
  while (1)
  {
    if (clapped)
    {
      clapped = false;
      if (first && clap_at - first <= 800)
      {
        first = 0;
        lamp = !lamp;
        pin_write(D7, lamp);
        printf("clap clap: lamp %s\r\n", lamp ? "on" : "off");
      }
      else
      {
        first = clap_at;
        printf("clap\r\n");
      }
    }
    if (first && millis() - first > 800)
    {
      first = 0;
      printf("only one: ignored\r\n");
    }
    wait_ms(5);
  }
}
