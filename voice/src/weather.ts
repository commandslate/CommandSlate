// The call's weather tool: Open-Meteo's geocoder and forecast, which need no
// key. The place asked about is the only thing sent.

const CODES: Record<number, string> = {
  0: "clear sky",
  1: "mostly clear",
  2: "partly cloudy",
  3: "overcast",
  45: "fog",
  48: "freezing fog",
  51: "light drizzle",
  53: "drizzle",
  55: "heavy drizzle",
  56: "freezing drizzle",
  57: "freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "light showers",
  81: "showers",
  82: "violent showers",
  85: "snow showers",
  86: "heavy snow showers",
  95: "thunderstorm",
  96: "thunderstorm with hail",
  99: "thunderstorm with heavy hail",
};

const sky = (code: unknown) => CODES[Number(code)] ?? "unknown";

async function json(url: URL): Promise<Record<string, any>> {
  const reply = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!reply.ok) throw new Error(`The weather service answered ${reply.status}.`);
  return (await reply.json()) as Record<string, any>;
}

/** Now and the next three days at [place], as a small object for the model to put into words. */
export async function weather(place: string): Promise<string> {
  const find = new URL("https://geocoding-api.open-meteo.com/v1/search");
  find.search = new URLSearchParams({ name: place, count: "1", language: "en", format: "json" }).toString();
  const spot = (await json(find)).results?.[0];
  if (!spot) throw new Error(`No place called ${place} was found.`);
  const ask = new URL("https://api.open-meteo.com/v1/forecast");
  ask.search = new URLSearchParams({
    latitude: String(spot.latitude),
    longitude: String(spot.longitude),
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "3",
  }).toString();
  const got = await json(ask);
  const now = got.current ?? {};
  const days = got.daily ?? {};
  return JSON.stringify({
    place: [spot.name, spot.admin1, spot.country].filter(Boolean).join(", "),
    units: { temperature: "Celsius", wind: "kilometres an hour" },
    now: { sky: sky(now.weather_code), temperature: now.temperature_2m, feelsLike: now.apparent_temperature, wind: now.wind_speed_10m, raining: Number(now.precipitation) > 0 },
    days: ((days.time as string[] | undefined) ?? []).map((date, i) => ({
      date,
      sky: sky(days.weather_code?.[i]),
      high: days.temperature_2m_max?.[i],
      low: days.temperature_2m_min?.[i],
      chanceOfRain: days.precipitation_probability_max?.[i],
    })),
  });
}
