# Корова на граблях

3D-игра: всратую корову запускают из рогатки, она летит на граблях через пять локаций к порталу. Есть загон, молоко и склад, магазин, прокачка до 50 уровня, скины, награды, батл и онлайн.

## Скачать
Открой [Releases](../../releases/latest) и скачай `cow-rake.apk`. Телефон спросит разрешение на установку из этого источника.

## Сборка
Каждый push в `main` собирает APK в GitHub Actions. Игра лежит в `web/cow.html`, `build_assets.py` кладёт её в приложение.

## Онлайн

Два телефона, одно поле, коровы летят навстречу друг другу: поиск соперника или комната по коду, таблица лидеров. У игры свой сервер в папке `server/` (Cloudflare Worker и один Durable Object, бесплатного тарифа хватает). Выкладывает его GitHub Actions, настроить нужно один раз:

1. [dash.cloudflare.com](https://dash.cloudflare.com/profile/api-tokens) → API Tokens → Create Token → шаблон «Edit Cloudflare Workers».
2. Account ID есть на странице Workers & Pages.
3. В репозитории: Settings → Secrets and variables → Actions → добавить `CLOUDFLARE_API_TOKEN` и `CLOUDFLARE_ACCOUNT_ID`.
4. Actions → Server → Run workflow. Проверка: https://cowrake.kikorikkikorik76.workers.dev показывает `{"app":"cow-rake","ready":true}`.

Если адрес получился другим, поменяй `SERVER` в `web/cow.html`. Результаты присылает сам телефон, поэтому от читеров защита слабая.

Ещё есть батл против ботов по тем же правилам.
