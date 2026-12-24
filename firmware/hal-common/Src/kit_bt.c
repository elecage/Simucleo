/* kit: HC-05 Bluetooth on USART1 (D8 = TX, D2 = RX), 9600 baud. */
#include <stdarg.h>
#include "kit.h"

UART_HandleTypeDef huart1;
static uint8_t byte_in;
static volatile char in[128];
static volatile uint8_t head, tail;

void bt_init(void)
{
  huart1.Instance = USART1;
  huart1.Init.BaudRate = 9600;
  huart1.Init.Mode = UART_MODE_TX_RX;
  if (HAL_UART_Init(&huart1) != HAL_OK)
  {
    Error_Handler();
  }
  HAL_UART_Receive_IT(&huart1, &byte_in, 1);
}

/* Called by HAL_UART_RxCpltCallback in kit_core.c. */
void kit_bt_received(void)
{
  uint8_t next = (head + 1) % sizeof in;
  if (next != tail)
  {
    in[head] = (char)byte_in;
    head = next;
  }
  HAL_UART_Receive_IT(&huart1, &byte_in, 1);
}

bool bt_line(char *buf, int size)
{
  static char line[64];
  static unsigned n;
  while (tail != head)
  {
    char c = in[tail];
    tail = (tail + 1) % sizeof in;
    if (c != '\r' && c != '\n')
    {
      if (n < sizeof line - 1)
      {
        line[n++] = c;
      }
    }
    else if (n > 0)
    {
      line[n] = 0;
      n = 0;
      snprintf(buf, (size_t)size, "%s", line);
      return true;
    }
  }
  return false;
}

void bt_printf(const char *fmt, ...)
{
  char s[96];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(s, sizeof s, fmt, ap);
  va_end(ap);
  if (n > (int)sizeof s - 1)
  {
    n = sizeof s - 1;
  }
  HAL_UART_Transmit(&huart1, (uint8_t *)s, (uint16_t)n, 200);
}
