/* OCR 管线的公共类型。不放界面文字。 */

/** RGBA 像素（和 ImageData 同一个布局） */
export interface Img {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 轴对齐的文字框，像素坐标（原图） */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrLine {
  text: string;
  box: Box;
  /** 识别置信度（每个字的最大概率的平均，0–1） */
  score: number;
}
