// The DMA requests the configuration tool can set up (ADC1, USART, SPI,
// I2S, I2C and SDIO), with the streams and channels that carry them on the STM32F401
// (RM0368 tables 28 and 29; the simulator core has the same map).

/** Request (`ADC1`, `USART2_RX`) → [stream, channel] choices, CubeMX's default first. */
export const DMA_REQUESTS: Record<string, [string, number][]> = {
  ADC1: [["DMA2_Stream0", 0], ["DMA2_Stream4", 0]],
  USART1_RX: [["DMA2_Stream2", 4], ["DMA2_Stream5", 4]],
  USART1_TX: [["DMA2_Stream7", 4]],
  USART2_RX: [["DMA1_Stream5", 4]],
  USART2_TX: [["DMA1_Stream6", 4]],
  USART6_RX: [["DMA2_Stream1", 5], ["DMA2_Stream2", 5]],
  USART6_TX: [["DMA2_Stream6", 5], ["DMA2_Stream7", 5]],
  I2C1_RX: [["DMA1_Stream0", 1], ["DMA1_Stream5", 1]],
  I2C1_TX: [["DMA1_Stream6", 1], ["DMA1_Stream7", 1]],
  I2C2_RX: [["DMA1_Stream2", 7], ["DMA1_Stream3", 7]],
  I2C2_TX: [["DMA1_Stream7", 7]],
  I2C3_RX: [["DMA1_Stream1", 1], ["DMA1_Stream2", 3]],
  I2C3_TX: [["DMA1_Stream4", 3], ["DMA1_Stream5", 6]],
  SPI1_RX: [["DMA2_Stream0", 3], ["DMA2_Stream2", 3]],
  SPI1_TX: [["DMA2_Stream3", 3], ["DMA2_Stream5", 3]],
  SPI2_RX: [["DMA1_Stream3", 0]],
  SPI2_TX: [["DMA1_Stream4", 0]],
  SPI3_RX: [["DMA1_Stream0", 0], ["DMA1_Stream2", 0]],
  SPI3_TX: [["DMA1_Stream5", 0], ["DMA1_Stream7", 0]],
  I2S2_EXT_RX: [["DMA1_Stream3", 3]],
  I2S2_EXT_TX: [["DMA1_Stream4", 2]],
  I2S3_EXT_RX: [["DMA1_Stream2", 2], ["DMA1_Stream0", 3]],
  I2S3_EXT_TX: [["DMA1_Stream5", 2]],
  SDIO_RX: [["DMA2_Stream3", 4], ["DMA2_Stream6", 4]],
  SDIO_TX: [["DMA2_Stream6", 4], ["DMA2_Stream3", 4]],
};

export const dmaPeripheral = (request: string) => request.split("_")[0];
/**
 * Requests of a peripheral, receive first. I2S2 and I2S3 are SPI2 and SPI3 in
 * another mode: they use those requests, and the ones of their ext blocks.
 */
export const dmaRequestsOf = (p: string) => Object.keys(DMA_REQUESTS).filter((r) => dmaPeripheral(r) === p || (/^I2S/.test(p) && dmaPeripheral(r) === `SPI${p[3]}`));
export const dmaChannel = (request: string, stream: string) => DMA_REQUESTS[request]?.find(([s]) => s === stream)?.[1] ?? 0;
