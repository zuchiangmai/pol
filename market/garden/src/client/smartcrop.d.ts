declare module "smartcrop" {
  export interface CropBox {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }
  export interface CropResult {
    readonly topCrop: CropBox;
  }
  export interface CropOptions {
    readonly width: number;
    readonly height: number;
    readonly minScale?: number;
  }
  const smartcrop: {
    crop(image: HTMLImageElement | HTMLCanvasElement | ImageBitmap, options: CropOptions): Promise<CropResult>;
  };
  export default smartcrop;
}
