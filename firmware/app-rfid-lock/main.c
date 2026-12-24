/*
 * RFID door lock: registered cards open the door for 3 seconds.
 *
 *   RC522 on SPI1: SCK D13, MISO D12, MOSI D11, SDA D10, RST D9
 *   D7  relay IN (low = on) → solenoid lock on 5 V
 *   D5  green LED (open), D6 red LED (refused), D8 passive buzzer
 *   D15/D14  AT24C32 EEPROM: keeps the registered cards
 *   B1  register: the next card within 10 s is added
 */
#include "kit.h"

#define MAX_CARDS 8
#define MAGIC 0x52464944

typedef struct { uint32_t magic, count, uid[MAX_CARDS]; } Cards;

static Cards cards;

static int find(uint32_t uid)
{
  for (uint32_t i = 0; i < cards.count; i++)
  {
    if (cards.uid[i] == uid)
    {
      return (int)i;
    }
  }
  return -1;
}

int main(void)
{
  static Button b1 = {BUTTON};
  uint32_t learn_until = 0;
  kit_init();
  pin_out(D7);
  pin_write(D7, 1); /* relay off */
  pin_out(D5);
  pin_out(D6);
  if (!eeprom_read(0, &cards, sizeof cards) || cards.magic != MAGIC)
  {
    cards = (Cards){.magic = MAGIC};
  }
  rfid_init();
  printf("RFID lock: %lu card(s) registered. B1 adds one.\r\n", (unsigned long)cards.count);
  while (1)
  {
    if (button_pressed(&b1))
    {
      learn_until = millis() + 10000;
      printf("place the new card\r\n");
      beep(D8, 1200, 60);
    }
    bool learning = learn_until != 0 && millis() < learn_until;
    pin_write(D5, learning && millis() / 150 % 2); /* blinks while registering */
    uint32_t uid = rfid_card();
    if (uid != 0)
    {
      printf("card %08lX: ", (unsigned long)uid);
      if (learning && find(uid) < 0 && cards.count < MAX_CARDS)
      {
        cards.uid[cards.count++] = uid;
        eeprom_write(0, &cards, sizeof cards);
        learn_until = 0;
        printf("registered\r\n");
        beep(D8, 1800, 150);
      }
      else if (find(uid) >= 0)
      {
        printf("open\r\n");
        pin_write(D5, 1);
        pin_write(D7, 0);
        beep(D8, 1500, 100);
        wait_ms(3000);
        pin_write(D7, 1);
        pin_write(D5, 0);
        printf("locked\r\n");
      }
      else
      {
        printf("refused\r\n");
        pin_write(D6, 1);
        beep(D8, 250, 500);
        pin_write(D6, 0);
      }
    }
    wait_ms(30);
  }
}
