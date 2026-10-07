# Downloads official Squad kit icons (128px) from the Fandom wiki into
# apps/web/public/kits. Run once; the files are committed.
$dir = Join-Path $PSScriptRoot '..\apps\web\public\kits'
New-Item -ItemType Directory -Force $dir | Out-Null
$icons = @(
  @{ slug = 'automatic-rifleman'; url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/1/12/Icon_Automatic_Rifleman_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161342' },
  @{ slug = 'combat-engineer';   url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/6/64/Icon_Combat_Engineer_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161647' },
  @{ slug = 'crewman';           url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/6/67/Icon_Crewman_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161308' },
  @{ slug = 'grenadier';         url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/5/5b/Icon_Grenadier_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161503' },
  @{ slug = 'heavy-anti-tank';   url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/5/53/Icon_Heavy_Anti_Tank_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161607' },
  @{ slug = 'light-anti-tank';   url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/9/92/Icon_Light_Anti_Tank_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161522' },
  @{ slug = 'machine-gunner';    url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/a/a5/Icon_Machine_Gunner_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161554' },
  @{ slug = 'marksman';          url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/f/fc/Icon_Marksman_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161537' },
  @{ slug = 'medic';             url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/8/88/Icon_Medic_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161246' },
  @{ slug = 'pilot';             url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/6/69/Icon_Pilot.jpg/revision/latest/scale-to-width-down/128?cb=20200611032540' },
  @{ slug = 'raider';            url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/1/19/Icon_Raider_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161447' },
  @{ slug = 'rifleman';          url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/b/b9/Icon_Rifleman_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161322' },
  @{ slug = 'sapper';            url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/2/20/Icon_Sapper_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161626' },
  @{ slug = 'scout';             url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/5/59/Icon_Scout_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161708' },
  @{ slug = 'sniper';            url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/7/7e/Icon_Sniper_kit.png/revision/latest/scale-to-width-down/128?cb=20210529034112' },
  @{ slug = 'squad-leader';      url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/3/3b/Icon_Squad_Leader_kit.png/revision/latest/scale-to-width-down/128?cb=20190608161232' },
  @{ slug = 'unarmed';           url = 'https://static.wikia.nocookie.net/squad_gamepedia/images/5/5e/Icon_Unarmed_kit.png/revision/latest/scale-to-width-down/128?cb=20201119084752' }
)
foreach ($icon in $icons) {
  $ext = [IO.Path]::GetExtension(($icon.url -split '\?')[0])
  $out = Join-Path $dir ($icon.slug + $ext)
  Invoke-WebRequest -Uri $icon.url -OutFile $out -UseBasicParsing -Headers @{ 'User-Agent' = 'Mozilla/5.0' }
  Write-Output "$($icon.slug)$ext $((Get-Item $out).Length)B"
}
