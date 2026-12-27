# Запуск Spirit Node

Это отдельное операторское приложение. Узлу не требуется аккаунт мессенджера. Оператор предоставляет вычислительные ресурсы, адрес и трафик. Участники видят его IP и Peer ID. Содержимое личной переписки остаётся зашифрованным, но по сетевым метаданным возможна корреляция.

## Два узла на компьютере

В корне репозитория установите актуальную стабильную версию Rust с Cargo и штатный компоновщик платформы. Для Windows нужен комплект Visual Studio Build Tools с C++ и Windows SDK, для macOS — Xcode Command Line Tools. Соберите CLI.

```sh
cargo build --locked --release --manifest-path packages/relay-node/Cargo.toml --bin spirit-node
```

Исполняемый файл находится в `packages/relay-node/target/release/`, либо в соответствующем каталоге `CARGO_TARGET_DIR`. На Windows у него расширение `.exe`. Перейдите в этот каталог. В первом терминале выполните

```sh
./spirit-node --data-dir ./node-a --port 41417 --no-mdns
```

В журнале найдите строку `listening on /ip4/127.0.0.1/tcp/41417/p2p/…`. Для теста на том же компьютере скопируйте весь адрес со своим Peer ID. Во втором терминале замените `PEER_A` в команде

```sh
./spirit-node --data-dir ./node-b --port 41418 --no-mdns --bootstrap /ip4/127.0.0.1/tcp/41417/p2p/PEER_A --save-bootstrap
```

Оба процесса должны вывести `peer connected`. Дождитесь создания `node-b/ledger.peers`. Остановите B через Ctrl+C и запустите снова с тем же каталогом без параметров bootstrap. Проверьте, что Peer ID остался прежним, а соединение восстановилось. Теперь передайте адрес B узлу C и отключите A. Не запускайте два процесса с одним каталогом.

## Подключение через разные сети

1. На каждом из нескольких независимо управляемых узлов выберите постоянный порт, например 41417. Обеспечьте входящий TCP и по возможности UDP для QUIC. Сверьте Peer ID по доверенному каналу. Для работы через интернет нужен маршрутизируемый адрес, открытый межсетевой экран и, при необходимости, перенаправление портов. За CGNAT без доступного IPv6 проброс на домашнем маршрутизаторе может не помочь. Исходящее подключение такого узла всё ещё полезно.
2. Передайте участникам адреса с разными операторами и сетями. Для TCP используйте `/ip4/IP/tcp/41417/p2p/PEER`, для QUIC — `/ip6/IP/udp/41417/quic-v1/p2p/PEER`. Варианты `/dns4/name`, `/dns6/name` и `/dns/name` зависят от DNS системы. За NAT укажите достижимый извне IP и внешний порт. Локальные адреса в журнале не доказывают доступность из интернета. Проверьте соединение с другой сети.
3. Передайте CLI по одному `--bootstrap` на каждый адрес. Без `--save-bootstrap` адреса дополняют сохранённый список до остановки процесса. С этим флагом они заменяют список на диске. Один `--save-bootstrap` очищает закреплённые адреса. До 32 адресов в каждом списке. Допустимы только прямые адреса других узлов с Peer ID. HTTP, `dnsaddr` и цепочки ретрансляторов не подходят.
4. В SpiritChat **из этой ветки** откройте «Настройки → Сеть → Узлы входа». На iOS и Android введите по одному адресу в строку, нажмите «Сохранить узлы». Эти настройки относятся к текущему аккаунту. Проверьте появление соединений с ожидаемыми Peer ID и продвижение цепочки. Для поиска по имени через интернет включите соответствующую настройку на обеих сторонах. Проверьте получение первого сообщения, не открывая встречный чат заранее. Старым сборкам этот экран недоступен.
5. Для подтверждения новых имён хотя бы один участник должен создавать блоки. На настольном узле добавьте `--mine --mine-intensity 10` для нагрузки около 10% одного ядра. На новом CLI майнинг выключен по умолчанию. Без майнеров готовая цепочка и транспорт могут работать, но заявки не получают новых подтверждений.

По умолчанию mDNS включён. `--no-mdns` изолирует проверку от поиска по локальной сети. `--cover-traffic` включает фоновый трафик микс-сети. Все параметры доступны через `--help`. Самостоятельная установка из исходников не требует подключения к серверам проекта после сборки.

## Фоновая работа

Сначала выполните обычный запуск и сохраните адреса с `--save-bootstrap`. Укажите тот же абсолютный каталог при запуске в фоне. Закройте интерактивный экземпляр. Для нового оператора используйте отдельного непривилегированного пользователя. Каталог должен быть доступен только ему. На Unix установите режим 0700, на Windows ограничьте ACL.

### Linux

Поместите бинарный файл в `~/.local/bin/spirit-node`, затем сохраните в `~/.config/systemd/user/spirit-node.service`

```ini
[Unit]
Description=Spirit Node

[Service]
ExecStart=%h/.local/bin/spirit-node --data-dir %h/.local/share/spirit-node --port 41417
Restart=on-failure
RestartSec=15
UMask=0077
NoNewPrivileges=true
MemoryMax=768M

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now spirit-node
journalctl --user -u spirit-node -f
# Остановка и отмена автозапуска
systemctl --user disable --now spirit-node
```

Работа в отсутствие сеанса пользователя зависит от конфигурации user manager и lingering. Предел памяти примерный, его подбирают по размеру цепочки и загрузке.

### macOS

Сохраните файл `~/Library/LaunchAgents/org.spirit.node.preview.plist`, заменив USER на краткое имя учётной записи. Создайте каталог данных перед запуском.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>org.spirit.node.preview</string>
  <key>ProgramArguments</key><array>
    <string>/Users/USER/.local/bin/spirit-node</string>
    <string>--data-dir</string><string>/Users/USER/.local/share/spirit-node</string>
    <string>--port</string><string>41417</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
</dict></plist>
```

```sh
plutil -lint ~/Library/LaunchAgents/org.spirit.node.preview.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/org.spirit.node.preview.plist
# Остановка
launchctl bootout "gui/$(id -u)/org.spirit.node.preview"
```

Агент работает в сеансе пользователя.

### Windows

Поместите `spirit-node.exe` в `%LOCALAPPDATA%\SpiritNode`. В PowerShell создайте задачу для своего сеанса. Для автоматической работы на батарее проверьте настройки питания задачи.

```powershell
$root = Join-Path $env:LOCALAPPDATA 'SpiritNode'
$action = New-ScheduledTaskAction -Execute (Join-Path $root 'spirit-node.exe') -Argument ('--data-dir "' + $root + '\data" --port 41417')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User (whoami.exe)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName SpiritNode -Action $action -Trigger $trigger -Settings $settings
Start-ScheduledTask -TaskName SpiritNode
Get-ScheduledTaskInfo -TaskName SpiritNode
# Остановка и отмена автозапуска
Stop-ScheduledTask -TaskName SpiritNode
Unregister-ScheduledTask -TaskName SpiritNode
```

## Отдельное приложение Android

### Первая установка и обновления

Для первой установки используйте подписанный `SpiritNode-0.2-preview.apk`. Поддержаны arm64-v8a и x86_64, Android 8 и новее. Это отдельный пакет `org.spirit.node.preview`. Он не меняет данные SpiritChat. В нём нет автоматической загрузки обновлений. Разрыв соединения не требует переустановки.

1. Установите APK, откройте Spirit Node и оставьте порт 41417. Если адресов ещё нет, оставьте поле «Узлы входа» пустым. При первом запуске разрешите уведомления. Нажмите «Запустить узел».
2. Дождитесь статуса «Узел работает» и появления Peer ID. Ноль соединений у самого первого узла без соседей допустим. Сам запуск не создаёт внешнего маршрута через NAT.
3. Откройте «QR-код и адрес узла». Для SpiritChat на том же телефоне скопируйте адрес «Только этот телефон» с TCP. Для другого устройства в общей Wi-Fi сети выберите адрес интерфейса Wi-Fi с TCP. Адреса 127.0.0.1 и ::1 всегда ведут на само устройство. Для связи через разные сети потребуется адрес, по которому до узла могут достучаться оба клиента. Передавайте адреса доверенным участникам.
4. В SpiritChat из ветки `codex/spirit-independent-network` откройте «Настройки → Сеть → Узлы входа». Вставьте адрес или выберите «Сканировать QR-код узла». Это отдельный сканер для узлов, отличный от QR-кода контакта. Сканирование добавляет один прямой адрес в черновик. Сверьте Peer ID, затем нажмите «Сохранить узлы». Счётчик показывает число подключённых сохранённых узлов по уникальным Peer ID и наличие поддержки синхронизации. Он не подтверждает совпадение вершин цепочек. В прежних версиях SpiritChat можно попробовать «Подключить известный узел» вручную. Протоколы DHT старой и новой версий различаются.
5. Для обновления остановите службу, откройте новый подписанный APK и подтвердите «Обновить» в Android. Снова запустите службу и сравните Peer ID. При конфликте подписи остановитесь и проверьте источник APK. Не удаляйте приложение и не очищайте его хранилище. Локальный ключ `identity.seed` и реестр находятся в закрытом каталоге приложения `noBackupFilesDir`. При удалении или сбросе данных они теряются.

### Подпись тестового канала

Узел создаёт собственный Peer ID на Android. Выпускающий сборку разработчик отдельно хранит ключ подписи APK. Для обновления нужны тот же идентификатор пакета, та же подпись и возрастающий `versionCode`. Тестовый APK 0.1 из Actions подписан отладочным ключом и не обновляется напрямую до подписанного 0.2. На эмуляторе проверяется отдельная пара версий, подписанная одним временным ключом.

В GitHub Actions проверьте ревизию, результаты тестов и SHA-256 архива `spirit-node-android-unsigned`. Из доверенного задания загрузите ZIP без распаковки. Архив содержит неподписанный APK. На машине выпуска нужны Python 3.9+, JDK и Android SDK Build Tools. Держите `operator.p12` с псевдонимом `operator` и файл `password` вне репозитория, с доступом только для владельца. Сохраните защищённую резервную копию в независимом хранилище. Потеря ключа сорвёт дальнейшие обновления этого пакета поверх установленных копий.

```sh
export SPIRIT_NODE_SIGNING_DIR=/private/path/to/keystore
# Задайте DIGEST по данным Actions, например sha256:... для архива ZIP
python3 scripts/spirit-node/sign.py spirit-node-android-unsigned.zip "$DIGEST" 2 0.2-preview SpiritNode-0.2-preview.apk
sha256sum -c SpiritNode-0.2-preview.apk.sha256
```

Скрипт использует `apksigner` и `aapt2` из PATH либо явные пути `APKSIGNER_JAR` и `AAPT2`. Отпечаток сертификата проверяется до выдачи файла. Код и имя версии передаются явно. Для каждого нового релиза увеличивайте номер в Gradle и проверяйте его в команде выпуска. Не передавайте хранилище ключей и пароль в CI или другим участникам сети.

### Локальная сборка разработчика

Собирается из `apps/spirit-node-android` с JDK 17, Android SDK 35, NDK 28.2.13676358 и Rust stable. Понадобится путь ANDROID_HOME, установленная платформа и свежие инструменты SDK. В Bash из корня проекта выполните

```sh
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk --locked
bash apps/mobile/ios/scripts/build-android-native.sh
bash apps/android/gradlew -p apps/spirit-node-android --no-daemon assembleDebug
adb install -r apps/spirit-node-android/build/outputs/apk/debug/SpiritNode-debug.apk
```

Устанавливайте отладочную сборку на отдельное тестовое устройство или эмулятор. Её подпись отличается от подписи выпуска 0.2.

В окне укажите порт и адреса, разрешите уведомления, нажмите «Запустить узел». Адреса можно выделить и скопировать. Сверните приложение. Остановить узел можно в интерфейсе или через уведомление. Используется foreground service типа `specialUse`, запущенный явным действием пользователя. При смене активной сети служба заново открывает ядро с прежним ключом и базой. Майнинга в службе нет. Система может пересоздать службу после выгрузки процесса. После перезагрузки устройства или явной остановки нужен ручной запуск. Doze, настройки производителя, экономия трафика и ограничения multicast могут прерывать работу. Для публикации в Google Play требуется отдельное согласование типа службы.

[Ограничения протокола, данные и миграция](independent-network.md) · [Результаты проверок](network-verification.md)
