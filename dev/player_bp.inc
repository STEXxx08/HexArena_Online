// Included in the private player build. Classic protocol order is self,
// two allies, then three opponents. Never assume an ally uses our controller.
namespace online {
int classicRole(Profile profile, const Loadout& actual, int fallback) {
    for (int i = 0; i < int(specs[profile].size()); ++i) {
        const auto kit = decode(specs[profile][i].code);
        if (kit.main_w == actual.main_w && kit.sub_w == actual.sub_w) return i;
    }
    return fallback;
}

Loadout classicProposal(Profile profile, const Loadout* initial, int round, int ours, int theirs) {
    auto kit = initial[0];
    if (profile != ASTRA && profile != SOLAR && profile != CAT) return kit;
    int fronts = 0, healers = 0, blades = 0, snipers = 0, energy = 0, stealth = 0, sustain = 0;
    for (int i = 1; i < 3; ++i) {
        const auto& ally = initial[i];
        fronts += ally.main_w == WEP_BLADE;
        healers += ally.main_w == WEP_STAFF || ally.sub_w == WEP_STAFF;
    }
    for (int i = 3; i < 6; ++i) {
        const auto& enemy = initial[i];
        blades += enemy.main_w == WEP_BLADE;
        snipers += enemy.main_w == WEP_SNIPER;
        energy += enemy.main_w == WEP_ENERGY;
        stealth += enemy.move_s == MOVE_STEALTH;
        sustain += enemy.main_w == WEP_STAFF || enemy.sub_w == WEP_STAFF || enemy.def_s == DEF_GROWTH;
    }
    const bool behind = round > 0 && theirs > ours + 18;
    if (profile == ASTRA) {
        if (!fronts && kit.main_w != WEP_BLADE && (healers || blades >= 2))
            kit = decode(specs[ASTRA][0].code);
        else if (fronts == 2 && kit.main_w == WEP_BLADE)
            kit = decode(specs[ASTRA][1].code);
        else if (!healers && fronts && kit.main_w == WEP_ENERGY)
            kit.ult_s = ULT_BLESS;
        if (snipers >= 2 && kit.main_w != WEP_BLADE) kit.def_s = DEF_DEFLECT;
        else if (blades >= 2 && kit.body == BODY_SMALL && !fronts) kit.def_s = DEF_SHIELD;
        else if (stealth >= 2 && kit.main_w == WEP_ENERGY) kit.ult_s = ULT_LASER;
    } else if (profile == SOLAR) {
        if (!fronts && healers && (blades >= 2 || snipers >= 2))
            kit = decode(specs[SOLAR][0].code);
        if (blades >= 2 && kit.main_w == WEP_BLADE && !behind) {
            kit.body = BODY_LARGE;
            kit.def_s = DEF_GROWTH;
        } else if (snipers >= 2 && (stealth < 2 || behind) && kit.body != BODY_SMALL) {
            kit.def_s = DEF_DEFLECT;
            if (behind) kit.move_s = MOVE_DASH;
        } else if (behind && !healers && kit.main_w != WEP_STAFF) {
            kit = decode(specs[SOLAR][2].code);
        }
    } else {
        // Preserve Cat's ranged controller, including its energy primary.
        if (!healers && kit.main_w == WEP_ENERGY && kit.sub_w != WEP_STAFF)
            kit = decode(specs[CAT][0].code);
        if (snipers >= 2 && kit.main_w == WEP_ENERGY && kit.sub_w != WEP_STAFF) {
            kit.move_s = MOVE_DASH;
            kit.def_s = DEF_SHIELD;
        } else if (energy >= 2 && kit.main_w == WEP_ENERGY) kit.def_s = DEF_DEFLECT;
        else if (blades >= 2 && kit.main_w == WEP_STAFF && !fronts) kit.def_s = DEF_SHIELD;
        if (sustain >= 2 && healers && kit.main_w == WEP_ENERGY) kit.ult_s = ULT_DEATH;
    }
    return kit;
}
}
