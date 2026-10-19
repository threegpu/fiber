export const GLOBE_RADIUS = 2.2;

export function geographicPosition(
  longitude: number,
  latitude: number,
  radius = GLOBE_RADIUS,
): [number, number, number] {
  const lon = (longitude * Math.PI) / 180;
  const lat = (latitude * Math.PI) / 180;
  return [
    radius * Math.cos(lat) * Math.sin(lon),
    radius * Math.sin(lat),
    radius * Math.cos(lat) * Math.cos(lon),
  ];
}

/** Equal-area distribution: chart points become a globe without clustering at the poles. */
export function globePosition(
  index: number,
  count: number,
): [number, number, number] {
  const y = 1 - (2 * (index + 0.5)) / count;
  const longitude = index * Math.PI * (3 - Math.sqrt(5));
  const ring = Math.sqrt(1 - y * y);
  return [
    Math.sin(longitude) * ring * GLOBE_RADIUS,
    y * GLOBE_RADIUS,
    Math.cos(longitude) * ring * GLOBE_RADIUS,
  ];
}
