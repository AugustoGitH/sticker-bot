export const frameFilter = (fullFrame: boolean) => fullFrame
  ? 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos'
  : 'scale=512:512:force_original_aspect_ratio=increase:flags=lanczos,crop=512:512';
