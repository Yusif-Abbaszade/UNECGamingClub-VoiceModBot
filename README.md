# Discord Voice Recorder

Bot xidməti seçilmiş Discord serverində insan iştirakçısı olan voice kanallarına avtomatik qoşulur, kanaldakı səsi qarışıq stereo MP3 kimi yazır və kanal boşaldıqda yazını tamamlayır.

## Davranış

- `DISCORD_BOT_TOKENS` siyahısındakı hər bot eyni anda bir kanalı yaza bilər.
- Aktiv kanallar bot boşalana qədər qoşulma növbəsində saxlanılır. Növbədəki kanalın gözləmə müddəti yazılmır; bütün kanalların dərhal yazılması üçün bot sayını mümkün paralel kanal sayına çatdırın.
- Hər yazı 6 saatlıq hissələrə bölünür. FFmpeg eyni səs axınını kəsmədən yeni MP3 faylına keçir.
- Yazı aparmayan botlar `IDLE_CHANNEL_ID` ilə göstərilən voice kanalında səssiz və deaf vəziyyətdə gözləyir; bu kanal heç vaxt yazılmır.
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
2. **Privileged Gateway Intents**-dən heç birini aktivləşdirmək lazım deyil. Kod `Guilds` və `GuildVoiceStates` intent-lərindən istifadə edir.
3. **OAuth2 > URL Generator** bölməsində `bot` scope-u və `View Channels`, `Connect` icazələrini seçin. Botu yazı aparılacaq serverə dəvət edin. Administrator icazəsi tələb olunmur.
4. Bot səs qəbul etməlidir; onu Discord daxilində serverdə deaf etməyin. Proqram `selfDeaf: false` ilə qoşulur.

Hər əlavə botu da eyni serverə dəvət edin. Bot sayını sonradan artırmaq üçün yeni tokeni vergüllə siyahıya əlavə edib xidməti yenidən başladın.

## AWS EC2 (eu-north-1) və EBS

1. EC2 instansını `eu-north-1` regionunda başladın və davamlı EBS həcmi əlavə edib, məsələn, `/mnt/voice-recordings` nöqtəsinə mount edin.
2. Node.js 22.12+ quraşdırın və layihə qovluğunda `npm install` işlədin.
3. `.env` faylında `RECORDINGS_DIR=/mnt/voice-recordings` təyin edin.
4. `DISCORD_BOT_TOKENS` və `DISCORD_GUILD_ID` dəyərlərini serverdə təhlükəsiz saxlayın; `.env` faylını Git-ə commit etməyin.
5. Xidməti `npm start`-la, restart zamanı avtomatik bərpa olunan systemd service manager vasitəsilə işlədin.

128 kbit/s MP3 üçün bir 6 saatlıq fayl təxminən 345 MB disk tutur. Həcmi eyni vaxtlı kanallar, saxlanma müddəti və boş disk ehtiyatına uyğun seçin. Disk dolduqda yazı uğursuz ola bilər; EBS boş yerinə monitorinq qurun.
