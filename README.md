# Discord Voice Recorder

Bot xidməti seçilmiş Discord serverində insan iştirakçısı olan voice kanallarına avtomatik qoşulur, kanaldakı səsi qarışıq stereo MP3 kimi yazır və kanal boşaldıqda yazını tamamlayır.

## Davranış

- `DISCORD_BOT_TOKENS` siyahısındakı hər bot eyni anda bir kanalı yaza bilər.
- Aktiv kanallar bot boşalana qədər qoşulma növbəsində saxlanılır. Növbədəki kanalın gözləmə müddəti yazılmır; bütün kanalların dərhal yazılması üçün bot sayını mümkün paralel kanal sayına çatdırın.
- Hər yazı 6 saatlıq hissələrə bölünür. FFmpeg eyni səs axınını kəsmədən yeni MP3 faylına keçir.
- Yazı aparmayan botlar `IDLE_CHANNEL_ID` ilə göstərilən voice kanalında səssiz və deaf vəziyyətdə gözləyir; bu kanal heç vaxt yazılmır.
- `1547924314316083281` və `1548061547593469973` kanalları yazıdan xaric edilir. Əlavə istisnaları `EXCLUDED_CHANNEL_IDS`-ə vergüllə ayrılmış ID-lər kimi yazın.
- `1547763195794423888` kateqoriyasının altındakı bütün səs kanalları şəxsi otaq sayılır və yazılmır.
- Server Administrator icazəsi olan istifadəçilər `ugcvoice!leave` yazanda yalnız özləri ilə eyni səs kanalında olan bot çıxır; admin səsdə deyilsə xəbərdarlıq alır. Bot həmin kanal boşalana qədər ora yenidən qoşulmur.
- `ugcvoice!leaveall` bütün botları səs kanallarından çıxarıb `IDLE_CHANNEL_ID` ilə təyin olunmuş standart gözləmə kanalına qaytarır. Yazı gedirdisə, fayl çıxışdan əvvəl düzgün tamamlanır. Hər iki əmr yalnız Administrator icazəsi olan istifadəçilər üçündür.
- Ad formatı `gg.aa.iiii-kanaladi.mp3` olur. Həmin gün növbəti hissələr `-02`, `-03` ilə sonlanır.
- Tarixlər `Asia/Baku` saat qurşağına görə hesablanır.
- Fayllar `RECORDINGS_DIR/<server-id>/<kanal-id>-<kanal-adi>/` altında saxlanır. Kanal ID-si eyni adlı kanalların fayllarının qarışmasının qarşısını alır.
- Səs qarışdırıldığı üçün iştirakçılar ayrıca trek kimi saxlanmır.

Discord səsini almaq üçün bot voice kanalına qoşulmalıdır. Admin icazəsi bu məhdudiyyəti aradan qaldırmır. İştirakçılara yazı aparıldığı barədə server qaydalarına uyğun bildiriş verin və lazımi razılıqları alın.

## Lokal işə salma

Tələblər: Node.js 22.12 və ya daha yeni versiya.

1. `.env.example` faylını `.env` adı ilə köçürün.
2. `DISCORD_BOT_TOKENS` sahəsinə bot tokenlərini vergüllə ayıraraq daxil edin.
3. `DISCORD_GUILD_ID` sahəsinə yazılacaq serverin ID-sini daxil edin.
4. Botların boş vaxtı gözləyəcəyi kanal üçün `IDLE_CHANNEL_ID`-ni təyin edin (standart: `1547924314316083281`).
5. Asılılıqları quraşdırın və botu başladın:

```powershell
npm install
npm test
npm run build
npm start
```

Tokenləri `.env` xaricində paylaşmayın və Git-ə əlavə etməyin. Yeni bot əlavə etmək üçün Developer Portal-da ayrıca bot tətbiqi yaradın, tokenini `DISCORD_BOT_TOKENS` siyahısına əlavə edin və prosesi yenidən başladın.

## Discord Developer Portal

Hər bot tətbiqi üçün:

1. **Bot** bölməsində bot yaradın və tokeni əldə edin.
2. `DISCORD_BOT_TOKENS` siyahısındakı ilk bot üçün **Bot > Privileged Gateway Intents** bölməsində **Message Content Intent**-i aktiv edin. Əmr yalnız ilk bot tərəfindən oxunur.
3. **OAuth2 > URL Generator** bölməsində `bot` scope-u və `View Channels`, `Connect`, `Send Messages` icazələrini seçin. Botu yazı aparılacaq serverə dəvət edin. Administrator icazəsi tələb olunmur.
4. Bot səs qəbul etməlidir; onu Discord daxilində serverdə deaf etməyin. Proqram `selfDeaf: false` ilə qoşulur.

Hər əlavə botu da eyni serverə dəvət edin. Bot sayını sonradan artırmaq üçün yeni tokeni vergüllə siyahıya əlavə edib xidməti yenidən başladın.

## AWS EC2 (eu-north-1) və EBS

1. EC2 instansını `eu-north-1` regionunda başladın və davamlı EBS həcmi əlavə edib, məsələn, `/mnt/voice-recordings` nöqtəsinə mount edin.
2. Node.js 22.12+ quraşdırın və layihə qovluğunda `npm install` işlədin.
3. `.env` faylında `RECORDINGS_DIR=/mnt/voice-recordings` təyin edin.
4. `DISCORD_BOT_TOKENS` və `DISCORD_GUILD_ID` dəyərlərini serverdə təhlükəsiz saxlayın; `.env` faylını Git-ə commit etməyin.
5. Xidməti `npm start`-la, restart zamanı avtomatik bərpa olunan systemd service manager vasitəsilə işlədin.

128 kbit/s MP3 üçün bir 6 saatlıq fayl təxminən 345 MB disk tutur. Həcmi eyni vaxtlı kanallar, saxlanma müddəti və boş disk ehtiyatına uyğun seçin. Disk dolduqda yazı uğursuz ola bilər; EBS boş yerinə monitorinq qurun.

## Şəxsi web panel

Web paneli əvvəlki `RECORDINGS_DIR` qovluğundakı MP3 yazılarını göstərir. Dinləmə, axtarış, kanal/tarix filtrləri, fayl yükləmə və yazını həmişəlik silmə yalnız admin girişindən sonra açılır. Silmə əvvəlcə təsdiq tələb edir. Audio faylları statik web qovluğundan yayımlanmır; API sessiyanı və silmə sorğusunun origin-ini yoxlayır. Silinmiş yazını paneldən bərpa etmək mümkün deyil.

1. `.env` faylında `WEB_ADMIN_USERNAME` və ən azı 12 simvolluq, unikal `WEB_ADMIN_PASSWORD` təyin edin.
2. `WEB_SESSION_SECRET` üçün ən azı 32 baytlıq yeni məxfi dəyər yaradın:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Nəticəni `.env`-də `WEB_SESSION_SECRET` kimi saxlayın; onu paylaşmayın. `WEB_PORT` standart olaraq `3000`, `WEB_HOST` isə `0.0.0.0`-dır. Paneli başlatmaq üçün:

```powershell
npm run web
```

Eyni kompüterdə `http://localhost:3000`, serverdə isə `http://SERVER_IP:3000` ünvanına keçin. Bu HTTP ünvanı yalnız lokal/etibarlı şəbəkə sınağı üçündür: internet üzərindən parol və audio şifrəsiz ötürülə bilər. İctimai istifadədən əvvəl Nginx/Caddy reverse proxy arxasında HTTPS qoşun, TLS sertifikatını quraşdırın, `.env`-də `WEB_COOKIE_SECURE=true`, `WEB_HOST=127.0.0.1`, `WEB_TRUST_PROXY=true` edin və firewall-da yalnız HTTPS portunu (adətən 443) açıq saxlayın. Panel və bot eyni EC2 instansında işləyirsə, `RECORDINGS_DIR` hər ikisi üçün eyni EBS qovluğuna baxmalıdır.

Parol 5 uğursuz cəhddən sonra həmin IP üçün 15 dəqiqəlik məhdudlaşdırılır; giriş sessiyası 12 saatdan sonra bitir. HTTPS reverse proxy nümunə quruluşu:

```nginx
server {
    listen 443 ssl;
    server_name recordings.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```
