/* kit: NeoPixels on D5 (PB4, TIM3_CH1) — 800 kHz PWM, DMA writes each
 * bit's pulse width. See hal-neopixel-dma for the same thing in full. */
#include "kit.h"

#define MAX_PIXELS 64
#define RESET_SLOTS 50 /* low for more than 50 µs ends the frame */

static TIM_HandleTypeDef htim3;
static DMA_HandleTypeDef hdma;
static uint32_t colours[MAX_PIXELS];
static uint16_t slots[MAX_PIXELS * 24 + RESET_SLOTS];
static int count;
static volatile bool busy;

void pixels_init(int n)
{
  count = n > MAX_PIXELS ? MAX_PIXELS : n;
  pwm_init(D5, 800000); /* sets the pin and channel up; 105 ticks a bit */
  htim3.Instance = TIM3;
  __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, 0);
  __HAL_RCC_DMA1_CLK_ENABLE();
  hdma.Instance = DMA1_Stream4;
  hdma.Init.Channel = DMA_CHANNEL_5;
  hdma.Init.Direction = DMA_MEMORY_TO_PERIPH;
  hdma.Init.PeriphInc = DMA_PINC_DISABLE;
  hdma.Init.MemInc = DMA_MINC_ENABLE;
  hdma.Init.PeriphDataAlignment = DMA_PDATAALIGN_HALFWORD;
  hdma.Init.MemDataAlignment = DMA_MDATAALIGN_HALFWORD;
  hdma.Init.Mode = DMA_NORMAL;
  hdma.Init.Priority = DMA_PRIORITY_HIGH;
  hdma.Init.FIFOMode = DMA_FIFOMODE_DISABLE;
  if (HAL_DMA_Init(&hdma) != HAL_OK)
  {
    Error_Handler();
  }
  __HAL_LINKDMA(&htim3, hdma[TIM_DMA_ID_CC1], hdma);
  htim3.State = HAL_TIM_STATE_READY;
  for (int i = 0; i < 4; i++)
  {
    htim3.ChannelState[i] = HAL_TIM_CHANNEL_STATE_READY;
  }
  HAL_NVIC_SetPriority(DMA1_Stream4_IRQn, 1, 0);
  HAL_NVIC_EnableIRQ(DMA1_Stream4_IRQn);
}

void DMA1_Stream4_IRQHandler(void) { HAL_DMA_IRQHandler(&hdma); }

void HAL_TIM_PWM_PulseFinishedCallback(TIM_HandleTypeDef *htim)
{
  HAL_TIM_PWM_Stop_DMA(htim, TIM_CHANNEL_1);
  busy = false;
}

void pixels_set(int i, uint32_t c)
{
  if (i >= 0 && i < count)
  {
    colours[i] = c;
  }
}

void pixels_fill(uint32_t c)
{
  for (int i = 0; i < count; i++)
  {
    colours[i] = c;
  }
}

void pixels_show(void)
{
  while (busy) /* the previous frame is still going out */
  {
    __WFI();
  }
  uint16_t *p = slots;
  for (int i = 0; i < count; i++)
  {
    /* On the wire: green, red, blue, most significant bit first. */
    uint32_t c = colours[i], grb = (c >> 8 & 0xFF) << 16 | (c >> 16 & 0xFF) << 8 | (c & 0xFF);
    for (int bit = 23; bit >= 0; bit--)
    {
      *p++ = grb >> bit & 1 ? 67 : 34; /* 0.8 µs = 1, 0.4 µs = 0 */
    }
  }
  memset(p, 0, RESET_SLOTS * sizeof *p);
  busy = true;
  if (HAL_TIM_PWM_Start_DMA(&htim3, TIM_CHANNEL_1, (uint32_t *)slots, (uint16_t)(count * 24 + RESET_SLOTS)) != HAL_OK)
  {
    Error_Handler();
  }
}

uint32_t rgb(float r, float g, float b)
{
  return (uint32_t)(clampf(r, 0, 1) * 255) << 16 | (uint32_t)(clampf(g, 0, 1) * 255) << 8 | (uint32_t)(clampf(b, 0, 1) * 255);
}

uint32_t hsv(float hue, float s, float v)
{
  float c[3];
  for (int i = 0; i < 3; i++)
  {
    float k = fmodf(hue / 60 + (float)(5 - 2 * i), 6);
    float m = k < 4 - k ? k : 4 - k;
    c[i] = v - v * s * clampf(m, 0, 1);
  }
  return rgb(c[0], c[1], c[2]);
}
