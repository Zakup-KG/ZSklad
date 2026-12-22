# Установка ZSklad на сервер

Рассчитано на тот же домашний сервер, где уже работает Zakup.KG (Ubuntu, Tailscale Funnel). Программы не мешают друг
другу: у ZSklad свой пользователь, папка `/opt/zsklad`, порт `8031` и своя база.

## 1. Файлы

```bash
sudo apt install -y git sqlite3
sudo useradd --system --create-home --home-dir /opt/zsklad --shell /usr/sbin/nologin zsklad
sudo git clone https://github.com/Zakup-KG/ZSklad.git /opt/zsklad/repo
sudo ln -s /opt/zsklad/repo/server /opt/zsklad/server
sudo cp /opt/zakup/server/pocketbase /opt/zsklad/server/pocketbase
sudo chown -R zsklad:zsklad /opt/zsklad
```

PocketBase берём тот же, что у Zakup.KG (0.43.1). Если Zakup.KG на другом сервере, скачайте его, как описано там.

## 2. Служба

```bash
sudo cp /opt/zsklad/server/deploy/zsklad.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now zsklad
curl -s 127.0.0.1:8031/api/health
```

Администратор базы. Нужен, если владелец забудет пароль. Пароль длинный, почта может быть любой:

```bash
sudo -u zsklad /opt/zsklad/server/pocketbase superuser upsert admin@zsklad.local 'длинный-сложный-пароль' --dir /opt/zsklad/server/pb_data
```

## 3. Адрес в интернете

Zakup.KG занимает порт 443, поэтому ZSklad открываем на 8443. Настройку Zakup.KG эта команда не меняет:

```bash
sudo tailscale funnel --bg --https=8443 8031
tailscale funnel status
```

Адрес будет вида `https://<имя>.ts.net:8443`. Панель PocketBase (`/_/`) из интернета закрыта: она открывается через
SSH-туннель `ssh -L 8031:127.0.0.1:8031 ЛОГИН@СЕРВЕР` по адресу `http://127.0.0.1:8031/_/`.

## 4. Связь с Zakup.KG

Уже включена в службе: `ZAKUP_URL=http://127.0.0.1:8030`. Если адрес другой или нужна кнопка «Открыть Zakup.KG»,
создайте `/opt/zsklad/sklad.env`:

```
ZAKUP_URL=http://127.0.0.1:8030
ZAKUP_SITE=https://адрес-zakup-kg/app/
```

и перезапустите: `sudo systemctl restart zsklad`. В самом Zakup.KG ничего менять не нужно.

## 5. Резервные копии

```bash
sudo mkdir -p /mnt/backup
sudo /opt/zsklad/server/deploy/backup.sh /mnt/backup
sudo crontab -e     # добавить: 40 3 * * * /opt/zsklad/server/deploy/backup.sh /mnt/backup
```

`/mnt/backup` должен быть на другом диске. В копии лежат ключи входа в Zakup.KG, поэтому никому её не передавайте.

Восстановление: `sudo systemctl stop zsklad`, распаковать копию в `pb_data/data.db`, удалить рядом `data.db-wal` и
`data.db-shm`, `sudo chown zsklad:zsklad` на файл, запустить службу.

## 6. Обновление

```bash
sudo /opt/zsklad/server/deploy/backup.sh /mnt/backup
sudo -u zsklad git -C /opt/zsklad/repo pull
sudo systemctl restart zsklad
journalctl -u zsklad -n 50
```

База обновляется сама при запуске.

## Забыли пароль владельца

Панель PocketBase → коллекция `users` → найти по телефону → задать новый пароль.
