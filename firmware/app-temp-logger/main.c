/*
 * Temperature logger: keeps its readings in an EEPROM through a power cut.
 *
 *   D15/D14  DS3231 with its AT24C32 EEPROM (0x68, 0x57), AHT20 (0x38)
 *   D4  button to GND: prints the log as CSV
 *   B1  held for 2 s: erases the log
 *
 * The log is a ring of 200 records. Reset the board: it goes on where it
 * stopped.
 */
#include "kit.h"

#define RECORDS 200
#define PERIOD_MS 3000
#define MAGIC 0x4C4F4731

typedef struct { uint32_t magic, count; } Header;
typedef struct { uint8_t hour, minute, second, humidity; int16_t centi; uint8_t spare[2]; } Record;

static Header head;

static uint16_t address(uint32_t i) { return (uint16_t)(32 + i % RECORDS * sizeof(Record)); }

int main(void)
{
  static Button dump = {D4}, erase = {BUTTON};
  uint32_t t = 0;
  kit_init();
  if (!eeprom_read(0, &head, sizeof head) || head.magic != MAGIC)
  {
    head = (Header){MAGIC, 0};
  }
  printf("Logger: %lu records so far. D4 prints them.\r\n", (unsigned long)head.count);
  while (1)
  {
    if (every(&t, PERIOD_MS))
    {
      Clock k = {0};
      float c = 0, h = 0;
      if (rtc_read(&k) && aht20_read(&c, &h))
      {
        Record r = {(uint8_t)k.hour, (uint8_t)k.minute, (uint8_t)k.second, (uint8_t)h, (int16_t)(c * 100), {0}};
        /* The record first, then the count: a power cut between loses one record, not the log. */
        eeprom_write(address(head.count), &r, sizeof r);
        head.count++;
        eeprom_write(0, &head, sizeof head);
        printf("#%lu %.2f C %.0f %%\r\n", (unsigned long)head.count, c, h);
        pin_toggle(LED);
      }
    }
    if (button_pressed(&dump))
    {
      printf("time,celsius,humidity\r\n");
      for (uint32_t i = head.count > RECORDS ? head.count - RECORDS : 0; i < head.count; i++)
      {
        Record r;
        eeprom_read(address(i), &r, sizeof r);
        printf("%02d:%02d:%02d,%.2f,%d\r\n", r.hour, r.minute, r.second, (float)r.centi / 100, r.humidity);
      }
    }
    if (button_held(&erase, 2000))
    {
      head.count = 0;
      eeprom_write(0, &head, sizeof head);
      printf("log erased\r\n");
    }
    wait_ms(10);
  }
}
